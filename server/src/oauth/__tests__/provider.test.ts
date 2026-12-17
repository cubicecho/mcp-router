import type { ServerOAuth } from '@mcp-router/shared';
import type { OAuthDiscoveryState } from '@modelcontextprotocol/client';
import { describe, expect, it } from 'vitest';
import {
  callbackUrl,
  clientMetadataUrl,
  NeedsSignInError,
  type OAuthBackend,
  type PendingFlow,
  routerClientMetadata,
  StoredOAuthProvider,
} from '../provider.ts';

const SERVER = { id: '0193a8c4-0000-7000-8000-000000000001', name: 'weather' };
const HTTPS_BASE = 'https://router.example.com';
const PLAIN_BASE = 'http://192.168.1.10:3000';

/** The config store's sign-ins and the service's in-memory discovery, as plain maps a test can read back. */
class InMemoryOAuthBackend implements OAuthBackend {
  readonly signIns = new Map<string, ServerOAuth>();
  readonly discoveries = new Map<string, OAuthDiscoveryState>();
  readonly needsSignIn = new Set<string>();

  /**
   * @param [signIn] - The server's stored sign-in to start from.
   * @param [discovery] - What discovery found for the server, to start from.
   */
  constructor(signIn?: ServerOAuth, discovery?: OAuthDiscoveryState) {
    if (signIn) {
      this.signIns.set(SERVER.id, signIn);
    }
    if (discovery) {
      this.discoveries.set(SERVER.id, discovery);
    }
  }

  read(serverId: string): ServerOAuth | undefined {
    return this.signIns.get(serverId);
  }

  async write(serverId: string, mutate: (current: ServerOAuth) => ServerOAuth): Promise<void> {
    this.signIns.set(serverId, mutate(this.signIns.get(serverId) ?? {}));
  }

  discovery(serverId: string): OAuthDiscoveryState | undefined {
    return this.discoveries.get(serverId);
  }

  saveDiscovery(serverId: string, state: OAuthDiscoveryState | undefined): void {
    if (state) {
      this.discoveries.set(serverId, state);
      return;
    }
    this.discoveries.delete(serverId);
  }

  markNeedsSignIn(serverId: string): void {
    this.needsSignIn.add(serverId);
  }

  /** The server's sign-in as stored now. */
  get stored(): ServerOAuth | undefined {
    return this.signIns.get(SERVER.id);
  }
}

/**
 * Builds a sign-in started from the UI.
 *
 * @param base - The router's address for it.
 * @param [extra] - Any other fields, such as a saved verifier.
 * @returns The flow.
 */
const pendingFlow = (base: string, extra: Partial<PendingFlow> = {}): PendingFlow => ({
  state: 'state-1',
  serverId: SERVER.id,
  serverName: SERVER.name,
  base,
  uiOrigin: base,
  createdAt: 0,
  ...extra,
});

/**
 * Builds what discovery found at a login.
 *
 * @param takesMetadataUrls - Whether the login takes a client metadata URL as a client id.
 * @returns The discovery state.
 */
const discovered = (takesMetadataUrls: boolean): OAuthDiscoveryState => ({
  authorizationServerUrl: 'https://login.example.com',
  authorizationServerMetadata: {
    issuer: 'https://login.example.com',
    authorization_endpoint: 'https://login.example.com/authorize',
    token_endpoint: 'https://login.example.com/token',
    response_types_supported: ['code'],
    client_id_metadata_document_supported: takesMetadataUrls,
  },
});

const REGISTERED_CLIENT = { client_id: 'registered-client' };

describe('StoredOAuthProvider.clientInformation', () => {
  it('hands out a typed-in client with its secret', async () => {
    const backend = new InMemoryOAuthBackend({ clientId: 'typed-in', clientSecret: 'shh' });
    const provider = new StoredOAuthProvider(backend, SERVER);

    const client = await provider.clientInformation();

    expect(client).toEqual({ client_id: 'typed-in', client_secret: 'shh' });
  });

  it('hands out a typed-in client without a secret when none is stored', async () => {
    const backend = new InMemoryOAuthBackend({ clientId: 'typed-in' });
    const provider = new StoredOAuthProvider(backend, SERVER);

    const client = await provider.clientInformation();

    expect(client).toEqual({ client_id: 'typed-in' });
  });

  it('hands out a registered client when it was registered for this address', async () => {
    const backend = new InMemoryOAuthBackend({
      clientInformation: REGISTERED_CLIENT,
      redirectUri: callbackUrl(HTTPS_BASE),
    });
    const provider = new StoredOAuthProvider(backend, SERVER, pendingFlow(HTTPS_BASE));

    const client = await provider.clientInformation();

    expect(client).toEqual(REGISTERED_CLIENT);
  });

  it('ignores a registered client set up for another address', async () => {
    const backend = new InMemoryOAuthBackend({
      clientInformation: REGISTERED_CLIENT,
      redirectUri: callbackUrl('https://old.example.com'),
    });
    const provider = new StoredOAuthProvider(backend, SERVER, pendingFlow(HTTPS_BASE));

    const client = await provider.clientInformation();

    expect(client).toBeUndefined();
  });

  it('ignores a registered client that no longer parses', async () => {
    const backend = new InMemoryOAuthBackend({
      clientInformation: { client_id: 42 },
      redirectUri: callbackUrl(HTTPS_BASE),
    });
    const provider = new StoredOAuthProvider(backend, SERVER, pendingFlow(HTTPS_BASE));

    const client = await provider.clientInformation();

    expect(client).toBeUndefined();
  });

  it('refuses with NeedsSignInError when there is no client and no sign-in in progress', async () => {
    const provider = new StoredOAuthProvider(new InMemoryOAuthBackend(), SERVER);

    await expect(provider.clientInformation()).rejects.toThrow(NeedsSignInError);
  });

  it('marks the server as needing a sign-in when there is no client and no sign-in in progress', async () => {
    const backend = new InMemoryOAuthBackend();
    const provider = new StoredOAuthProvider(backend, SERVER);

    await expect(provider.clientInformation()).rejects.toThrow(NeedsSignInError);

    expect(backend.needsSignIn).toContain(SERVER.id);
  });

  it('offers the metadata URL as client id over plain HTTP to a login that takes one', async () => {
    const backend = new InMemoryOAuthBackend(undefined, discovered(true));
    const provider = new StoredOAuthProvider(backend, SERVER, pendingFlow(PLAIN_BASE));

    const client = await provider.clientInformation();

    expect(client).toEqual({ client_id: 'http://192.168.1.10:3000/oauth/client-metadata.json' });
  });

  it('saves the plain-HTTP metadata URL client beside its redirect URI', async () => {
    const backend = new InMemoryOAuthBackend(undefined, discovered(true));
    const provider = new StoredOAuthProvider(backend, SERVER, pendingFlow(PLAIN_BASE));

    await provider.clientInformation();

    expect(backend.stored).toEqual({
      clientInformation: { client_id: 'http://192.168.1.10:3000/oauth/client-metadata.json' },
      redirectUri: 'http://192.168.1.10:3000/oauth/callback',
    });
  });

  it.each([
    { case: 'over HTTPS, where the SDK offers it itself', base: HTTPS_BASE, takesMetadataUrls: true },
    { case: 'to a login that does not take metadata URLs', base: PLAIN_BASE, takesMetadataUrls: false },
  ])('leaves the client to the SDK $case', async ({ base, takesMetadataUrls }) => {
    const backend = new InMemoryOAuthBackend(undefined, discovered(takesMetadataUrls));
    const provider = new StoredOAuthProvider(backend, SERVER, pendingFlow(base));

    const client = await provider.clientInformation();

    expect(client).toBeUndefined();
  });
});

describe('StoredOAuthProvider addresses', () => {
  it.each([
    { case: 'a sign-in over HTTPS', base: HTTPS_BASE, expected: 'https://router.example.com/oauth/callback' },
    { case: 'a sign-in over plain HTTP', base: PLAIN_BASE, expected: 'http://192.168.1.10:3000/oauth/callback' },
  ])('redirects to the callback under the router’s address during $case', ({ base, expected }) => {
    const provider = new StoredOAuthProvider(new InMemoryOAuthBackend(), SERVER, pendingFlow(base));

    expect(provider.redirectUrl).toBe(expected);
  });

  it('redirects to the stored redirect URI without a sign-in in progress', () => {
    const backend = new InMemoryOAuthBackend({ redirectUri: 'https://router.example.com/oauth/callback' });
    const provider = new StoredOAuthProvider(backend, SERVER);

    expect(provider.redirectUrl).toBe('https://router.example.com/oauth/callback');
  });

  it('has no redirect URL without a sign-in in progress or a stored one', () => {
    const provider = new StoredOAuthProvider(new InMemoryOAuthBackend(), SERVER);

    expect(provider.redirectUrl).toBeUndefined();
  });

  it.each([
    {
      case: 'over HTTPS',
      flow: pendingFlow(HTTPS_BASE),
      expected: 'https://router.example.com/oauth/client-metadata.json',
    },
    { case: 'over plain HTTP', flow: pendingFlow(PLAIN_BASE), expected: undefined },
    { case: 'without a sign-in in progress', flow: undefined, expected: undefined },
  ])('offers the client metadata URL $case as $expected', ({ flow, expected }) => {
    const provider = new StoredOAuthProvider(new InMemoryOAuthBackend(), SERVER, flow);

    expect(provider.clientMetadataUrl).toBe(expected);
  });

  it.each([
    { base: 'https://router.example.com', expected: 'https://router.example.com/oauth/callback' },
    { base: 'https://router.example.com/', expected: 'https://router.example.com/oauth/callback' },
  ])('builds the callback URL under $base', ({ base, expected }) => {
    expect(callbackUrl(base)).toBe(expected);
  });

  it.each([
    { base: 'https://router.example.com', expected: 'https://router.example.com/oauth/client-metadata.json' },
    { base: 'https://router.example.com/', expected: 'https://router.example.com/oauth/client-metadata.json' },
  ])('builds the client metadata URL under $base', ({ base, expected }) => {
    expect(clientMetadataUrl(base)).toBe(expected);
  });
});

describe('StoredOAuthProvider.clientMetadata', () => {
  it('registers a confidential client when a client secret is stored', () => {
    const backend = new InMemoryOAuthBackend({ clientId: 'typed-in', clientSecret: 'shh' });
    const provider = new StoredOAuthProvider(backend, SERVER, pendingFlow(HTTPS_BASE));

    expect(provider.clientMetadata.token_endpoint_auth_method).toBe('client_secret_post');
  });

  it('registers a public client when no client secret is stored', () => {
    const provider = new StoredOAuthProvider(new InMemoryOAuthBackend(), SERVER, pendingFlow(HTTPS_BASE));

    expect(provider.clientMetadata.token_endpoint_auth_method).toBe('none');
  });

  it('asks for the stored scope', () => {
    const backend = new InMemoryOAuthBackend({ scope: 'read write' });
    const provider = new StoredOAuthProvider(backend, SERVER, pendingFlow(HTTPS_BASE));

    expect(provider.clientMetadata.scope).toBe('read write');
  });
});

describe('routerClientMetadata', () => {
  it('leaves the scope out when none is given', () => {
    const metadata = routerClientMetadata('https://router.example.com/oauth/callback');

    expect(metadata).not.toHaveProperty('scope');
  });
});

describe('StoredOAuthProvider tokens', () => {
  it('has no tokens when none are stored', () => {
    const provider = new StoredOAuthProvider(new InMemoryOAuthBackend(), SERVER);

    expect(provider.tokens()).toBeUndefined();
  });

  it('has no tokens when the stored ones no longer parse', () => {
    const backend = new InMemoryOAuthBackend({ tokens: { access_token: 42 } });
    const provider = new StoredOAuthProvider(backend, SERVER);

    expect(provider.tokens()).toBeUndefined();
  });

  it('keeps the old refresh token when a refresh sends none', async () => {
    const backend = new InMemoryOAuthBackend({
      tokens: { access_token: 'old', token_type: 'Bearer', refresh_token: 'keep-me' },
    });
    const provider = new StoredOAuthProvider(backend, SERVER);

    await provider.saveTokens({ access_token: 'new', token_type: 'Bearer' });

    expect(backend.stored?.tokens).toEqual({ access_token: 'new', token_type: 'Bearer', refresh_token: 'keep-me' });
  });

  it('dates the tokens it saves', async () => {
    const backend = new InMemoryOAuthBackend();
    const provider = new StoredOAuthProvider(backend, SERVER);

    await provider.saveTokens({ access_token: 'new', token_type: 'Bearer' });

    expect(new Date(backend.stored?.tokensSavedAt ?? '').toISOString()).toBe(backend.stored?.tokensSavedAt);
  });
});

describe('StoredOAuthProvider.redirectToAuthorization', () => {
  it('captures the login page on the sign-in in progress', () => {
    const flow = pendingFlow(HTTPS_BASE);
    const provider = new StoredOAuthProvider(new InMemoryOAuthBackend(), SERVER, flow);

    provider.redirectToAuthorization(new URL('https://login.example.com/authorize?state=state-1'));

    expect(flow.authorizationUrl).toBe('https://login.example.com/authorize?state=state-1');
  });

  it('marks the server as needing a sign-in when no sign-in is in progress', () => {
    const backend = new InMemoryOAuthBackend();
    const provider = new StoredOAuthProvider(backend, SERVER);

    provider.redirectToAuthorization(new URL('https://login.example.com/authorize'));

    expect(backend.needsSignIn).toContain(SERVER.id);
  });
});

describe('StoredOAuthProvider.codeVerifier', () => {
  it('returns the verifier saved on the sign-in in progress', () => {
    const provider = new StoredOAuthProvider(new InMemoryOAuthBackend(), SERVER, pendingFlow(HTTPS_BASE));
    provider.saveCodeVerifier('verifier-1');

    const verifier = provider.codeVerifier();

    expect(verifier).toBe('verifier-1');
  });

  it.each([
    { case: 'no sign-in is in progress', flow: undefined },
    { case: 'the sign-in has no verifier yet', flow: pendingFlow(HTTPS_BASE) },
  ])('throws when $case', ({ flow }) => {
    const provider = new StoredOAuthProvider(new InMemoryOAuthBackend(), SERVER, flow);

    expect(() => provider.codeVerifier()).toThrow('weather');
  });
});

describe('StoredOAuthProvider.invalidateCredentials', () => {
  const SIGNED_IN: ServerOAuth = {
    clientId: 'typed-in',
    clientInformation: REGISTERED_CLIENT,
    redirectUri: 'https://router.example.com/oauth/callback',
    tokens: { access_token: 'abc', token_type: 'Bearer' },
    tokensSavedAt: '2026-12-01T00:00:00.000Z',
  };

  it.each([
    {
      scope: 'verifier',
      signIn: SIGNED_IN,
      hasDiscovery: true,
      hasVerifier: false,
    },
    {
      scope: 'discovery',
      signIn: SIGNED_IN,
      hasDiscovery: false,
      hasVerifier: true,
    },
    {
      scope: 'tokens',
      signIn: {
        clientId: 'typed-in',
        clientInformation: REGISTERED_CLIENT,
        redirectUri: 'https://router.example.com/oauth/callback',
      },
      hasDiscovery: true,
      hasVerifier: true,
    },
    {
      // Dropping the client drops the tokens obtained with it too.
      scope: 'client',
      signIn: { clientId: 'typed-in', redirectUri: 'https://router.example.com/oauth/callback' },
      hasDiscovery: true,
      hasVerifier: true,
    },
    {
      scope: 'all',
      signIn: { clientId: 'typed-in', redirectUri: 'https://router.example.com/oauth/callback' },
      hasDiscovery: false,
      hasVerifier: true,
    },
  ] as const)('forgets what $scope covers and keeps the rest', async ({ scope, signIn, hasDiscovery, hasVerifier }) => {
    const backend = new InMemoryOAuthBackend(SIGNED_IN, discovered(true));
    const flow = pendingFlow(HTTPS_BASE, { verifier: 'verifier-1' });
    const provider = new StoredOAuthProvider(backend, SERVER, flow);

    await provider.invalidateCredentials(scope);

    expect({
      signIn: backend.stored,
      hasDiscovery: provider.discoveryState() !== undefined,
      hasVerifier: flow.verifier !== undefined,
    }).toEqual({ signIn, hasDiscovery, hasVerifier });
  });
});
