import { ROUTER_TITLE, type ServerOAuth } from '@mcp-router/shared';
import {
  isHttpsUrl,
  type OAuthClientInformationMixed,
  type OAuthClientMetadata,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
  type OAuthTokens,
  type StandardSchemaV1Sync,
  specTypeSchemas,
} from '@modelcontextprotocol/client';

/**
 * Reads a stored value through one of the SDK's spec schemas.
 *
 * @typeParam T - What the schema parses to.
 * @param schema - The schema, as `specTypeSchemas` hands it out.
 * @param value - What was stored.
 * @returns The parsed value, or undefined when it no longer parses.
 */
function parseSpec<T>(schema: StandardSchemaV1Sync<unknown, T>, value: unknown): T | undefined {
  const parsed = schema['~standard'].validate(value);
  return parsed.issues === undefined ? parsed.value : undefined;
}

/** Where the login sends the browser back to, under the router's address. */
export const OAUTH_CALLBACK_PATH = '/oauth/callback';
/** Where the router's client metadata document is served, under its address. Doubles as its client id. */
export const CLIENT_METADATA_PATH = '/oauth/client-metadata.json';

/** A sign-in started from the UI and waiting for the login to send the browser back. */
export interface PendingFlow {
  /** The OAuth `state`: the key the callback is matched by, and its CSRF check. */
  state: string;
  /** The server signing in: its id keys its sign-in, its name is for messages and the UI. */
  serverId: string;
  serverName: string;
  /** The router's address for this sign-in: `PUBLIC_URL`, else the UI's origin. */
  base: string;
  /** The UI's origin; the sign-in window posts its result there. */
  uiOrigin: string;
  /** `Date.now()` at start; the flow expires `OAUTH_DEFAULTS.flowTtlMinutes` after it. */
  createdAt: number;
  /** The PKCE verifier, set when the SDK builds the authorization URL. */
  verifier?: string;
  /** The login page, captured from `redirectToAuthorization` for the UI to open. */
  authorizationUrl?: string;
}

/** The server a provider signs in: its id keys the sign-in, its name is for messages. */
export interface SigningInServer {
  id: string;
  name: string;
}

/** What a provider reads and writes, keyed by server id; the service implements it over the config store. */
export interface OAuthBackend {
  /** The server's stored sign-in, as last saved. */
  read(serverId: string): ServerOAuth | undefined;
  /** Replaces the server's stored sign-in with what `mutate` makes of it. */
  write(serverId: string, mutate: (current: ServerOAuth) => ServerOAuth): Promise<void>;
  /** Discovery results, kept in memory only: they are cheap to redo and not worth a config write. */
  discovery(serverId: string): OAuthDiscoveryState | undefined;
  /** Keeps the server's discovery results, or forgets them when given undefined. */
  saveDiscovery(serverId: string, state: OAuthDiscoveryState | undefined): void;
  /** Notes that the server asked for a login nobody can do from here. */
  markNeedsSignIn(serverId: string): void;
}

/** Thrown into the SDK when a background connect would need a login; the connect fails with it. */
export class NeedsSignInError extends Error {
  /**
   * Builds the error for one server.
   *
   * @param serverName - The server that needs a sign-in.
   */
  constructor(serverName: string) {
    super(`Server "${serverName}" needs you to sign in`);
    this.name = 'NeedsSignInError';
  }
}

/**
 * The router's redirect URI under an address.
 *
 * @param base - `PUBLIC_URL` or the UI's origin, with or without a trailing slash.
 * @returns `<base>/oauth/callback`.
 */
export function callbackUrl(base: string): string {
  return new URL(OAUTH_CALLBACK_PATH, base).toString();
}

/**
 * The router's client metadata document URL under an address, which is also its client id at a login that takes one.
 *
 * @param base - `PUBLIC_URL` or the UI's origin.
 * @returns `<base>/oauth/client-metadata.json`.
 */
export function clientMetadataUrl(base: string): string {
  return new URL(CLIENT_METADATA_PATH, base).toString();
}

/**
 * The client metadata the router registers with, and serves at its metadata URL.
 *
 * @param redirectUri - Its one redirect URI.
 * @param [options.scope] - Scopes to ask for when the server names none.
 * @param [options.confidential] - Whether it authenticates with a client secret.
 * @returns RFC 7591 client metadata.
 */
export function routerClientMetadata(
  redirectUri: string,
  options: { scope?: string; confidential?: boolean } = {},
): OAuthClientMetadata {
  return {
    client_name: ROUTER_TITLE,
    redirect_uris: [redirectUri],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: options.confidential ? 'client_secret_post' : 'none',
    ...(options.scope ? { scope: options.scope } : {}),
  };
}

/**
 * The SDK's `OAuthClientProvider` for one remote server, over its stored sign-in.
 *
 * @remarks
 * Two modes. **With a flow** it is the interactive half: the UI asked to sign in, so registering a client, building
 * the authorization URL and exchanging the code all happen against that flow's redirect URI. **Without one** it is
 * what the pool's transport holds for every remote: it hands out the stored token and lets the SDK refresh it, and
 * when that is not enough it marks the server as needing a sign-in rather than registering clients or starting logins
 * nobody will finish.
 *
 * It holds no tokens itself: every read goes to the store, so any number of these for one server agree, and one held
 * by a long-lived transport sees a sign-in done after it was made.
 */
export class StoredOAuthProvider implements OAuthClientProvider {
  private readonly backend: OAuthBackend;
  private readonly server: SigningInServer;
  private readonly flow?: PendingFlow;

  /**
   * @param backend - Where the sign-in is stored.
   * @param server - The base server; a workspace instance signs in as its server.
   * @param [flow] - The interactive sign-in this provider serves, when there is one.
   */
  constructor(backend: OAuthBackend, server: SigningInServer, flow?: PendingFlow) {
    this.backend = backend;
    this.server = server;
    this.flow = flow;
  }

  /**
   * Reads the server's sign-in as it is stored now.
   *
   * @returns The stored sign-in, or an empty one when there is none.
   */
  private stored(): ServerOAuth {
    return this.backend.read(this.server.id) ?? {};
  }

  /**
   * Where the login sends the browser back to.
   *
   * @returns The flow's callback URL during a sign-in; otherwise the one the stored sign-in was made with, if any.
   */
  get redirectUrl(): string | undefined {
    return this.flow ? callbackUrl(this.flow.base) : this.stored().redirectUri;
  }

  /**
   * The router's client metadata URL, for a login that takes one as a client id.
   *
   * @returns The URL during a sign-in over HTTPS; otherwise undefined.
   *
   * @remarks
   * The SDK refuses any URL but an HTTPS one here, even for a login that would not use it. A plain-HTTP router on a
   * LAN is handled in `clientInformation` instead.
   */
  get clientMetadataUrl(): string | undefined {
    if (!this.flow) {
      return undefined;
    }
    const url = clientMetadataUrl(this.flow.base);
    return isHttpsUrl(url) ? url : undefined;
  }

  /**
   * The metadata the router registers a client with.
   *
   * @returns RFC 7591 metadata, confidential when a client secret is stored.
   */
  get clientMetadata(): OAuthClientMetadata {
    const { scope, clientSecret } = this.stored();
    return routerClientMetadata(this.redirectUrl ?? '', { scope, confidential: clientSecret !== undefined });
  }

  /**
   * The `state` the login echoes back, which names the flow.
   *
   * @returns The flow's `state`, or empty without a flow.
   */
  state(): string {
    return this.flow?.state ?? '';
  }

  /**
   * The client to sign in as.
   *
   * @returns The typed-in or stored client, the metadata URL as a client id, or undefined to let the SDK register one.
   * @throws {@link NeedsSignInError} When there is no client and no sign-in in progress.
   *
   * @remarks
   * A typed-in client wins. A stored one is used only with the redirect URI it was set up with: a sign-in from another
   * address needs a client that accepts that address. With none and no flow, the connect is failed with
   * {@link NeedsSignInError} before the SDK registers anything. With a flow against a login that takes metadata URLs as
   * ids (Home Assistant), the URL is used directly even over plain HTTP, which the SDK would refuse to do itself; the
   * redirect URI shares its origin, which is what such a login checks.
   */
  async clientInformation(): Promise<OAuthClientInformationMixed | undefined> {
    const stored = this.stored();
    if (stored.clientId) {
      return { client_id: stored.clientId, ...(stored.clientSecret ? { client_secret: stored.clientSecret } : {}) };
    }
    const redirect = this.redirectUrl;
    const hasClientForThisAddress = stored.clientInformation && stored.redirectUri === redirect;
    if (hasClientForThisAddress) {
      const parsed = parseSpec(specTypeSchemas.OAuthClientInformation, stored.clientInformation);
      if (parsed) {
        return parsed;
      }
    }
    if (!this.flow) {
      this.backend.markNeedsSignIn(this.server.id);
      throw new NeedsSignInError(this.server.name);
    }
    const metadataUrl = clientMetadataUrl(this.flow.base);
    const takesMetadataUrls =
      this.backend.discovery(this.server.id)?.authorizationServerMetadata?.client_id_metadata_document_supported ===
      true;
    // The SDK only offers an HTTPS metadata URL itself; a plain-HTTP one is offered here.
    const offersPlainMetadataUrl = takesMetadataUrls && isHttpsUrl(metadataUrl) === false;
    if (offersPlainMetadataUrl) {
      const info = { client_id: metadataUrl };
      await this.saveClientInformation(info);
      return info;
    }
    return undefined;
  }

  /**
   * Stores a registered client beside the redirect URI it was registered for.
   *
   * @param info - The client the login registered.
   */
  async saveClientInformation(info: OAuthClientInformationMixed): Promise<void> {
    const redirectUri = this.redirectUrl;
    await this.backend.write(this.server.id, (current) => ({
      ...current,
      clientInformation: { ...info },
      redirectUri,
    }));
  }

  /**
   * The stored tokens.
   *
   * @returns The tokens, or undefined when none are stored or they no longer parse.
   */
  tokens(): OAuthTokens | undefined {
    const { tokens } = this.stored();
    if (!tokens) {
      return undefined;
    }
    return parseSpec(specTypeSchemas.OAuthTokens, tokens);
  }

  /**
   * Stores new tokens, keeping the old refresh token when a refresh sent none.
   *
   * @param tokens - What the login's token endpoint answered.
   */
  async saveTokens(tokens: OAuthTokens): Promise<void> {
    const redirectUri = this.redirectUrl;
    await this.backend.write(this.server.id, (current) => ({
      ...current,
      // A refresh may leave the refresh token out, meaning "keep using the one you have".
      tokens: { ...tokens, refresh_token: tokens.refresh_token ?? current.tokens?.refresh_token },
      tokensSavedAt: new Date().toISOString(),
      redirectUri,
    }));
  }

  /**
   * Captures the login URL for the UI; in the background there is nobody to send there, so it marks the server.
   *
   * @param authorizationUrl - The login page.
   */
  redirectToAuthorization(authorizationUrl: URL): void {
    if (this.flow) {
      this.flow.authorizationUrl = authorizationUrl.toString();
      return;
    }
    this.backend.markNeedsSignIn(this.server.id);
  }

  /**
   * Keeps the PKCE verifier on the flow, in memory only.
   *
   * @param verifier - The verifier the SDK made for this sign-in.
   */
  saveCodeVerifier(verifier: string): void {
    if (this.flow) {
      this.flow.verifier = verifier;
    }
  }

  /**
   * The PKCE verifier of the sign-in in progress.
   *
   * @returns The verifier.
   * @throws When no sign-in is in progress, or it has no verifier yet.
   */
  codeVerifier(): string {
    if (!this.flow?.verifier) {
      throw new Error(`No sign-in is in progress for server "${this.server.name}"`);
    }
    return this.flow.verifier;
  }

  /**
   * Keeps what discovery found, in memory only.
   *
   * @param state - The resource and authorization server metadata.
   */
  saveDiscoveryState(state: OAuthDiscoveryState): void {
    this.backend.saveDiscovery(this.server.id, state);
  }

  /**
   * What discovery found last.
   *
   * @returns The kept discovery results, or undefined when there are none.
   */
  discoveryState(): OAuthDiscoveryState | undefined {
    return this.backend.discovery(this.server.id);
  }

  /**
   * Forgets what the server's login rejected, so the next attempt starts over from that point.
   *
   * @param scope - What was rejected: the client, the tokens, the verifier, discovery, or all of them.
   */
  async invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery'): Promise<void> {
    if (scope === 'verifier') {
      if (this.flow) {
        this.flow.verifier = undefined;
      }
      return;
    }
    const dropsDiscovery = scope === 'all' || scope === 'discovery';
    if (dropsDiscovery) {
      this.backend.saveDiscovery(this.server.id, undefined);
    }
    if (scope === 'discovery') {
      return;
    }
    await this.backend.write(this.server.id, (current) => {
      const next = { ...current };
      const dropsClient = scope === 'all' || scope === 'client';
      if (dropsClient) {
        delete next.clientInformation;
      }
      delete next.tokens;
      delete next.tokensSavedAt;
      return next;
    });
  }
}
