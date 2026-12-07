// The one module that reads `process.env`. Every getter reads at call time and takes the environment as an
// argument, so a test passes its own.

import path from 'node:path';
import { DATABASE_DEFAULTS, isPrivateHost } from '@cubicecho/server-kit/db';
import type { SettingsFile } from '@mcp-router/shared';
import { CONNECTION_DEFAULTS, OIDC_DEFAULTS, type OidcSettings, SECRET_DEFAULTS } from '../core/defaults.ts';

/** The token `.env.example` used to ship with, which protects nothing once it is public. */
const PLACEHOLDER_TOKEN = 'change-me';

/** The highest TCP port number. */
const MAX_PORT = 65_535;

/** Where installed server packages and caches live when `DATA_DIR` is unset. */
const DEFAULT_DATA_DIR = './data';

/** A `DATABASE_URL` that names a Postgres server. */
const POSTGRES_URL = /^postgres(ql)?:\/\//i;

/** The values of a switch variable that turn it on. */
const TRUTHY_ENV = new Set(['1', 'true', 'yes', 'on']);

/** The values of a switch variable that turn it off. */
const FALSY_ENV = new Set(['0', 'false', 'no', 'off']);

/** The URL schemes a browser can reach the router at, as `URL.protocol` writes them. */
const HTTP_PROTOCOLS: ReadonlySet<string> = new Set(['http:', 'https:']);

/** The names and addresses only this machine can reach. A URL's hostname brackets IPv6, a bind address doesn't. */
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/** A hop count: digits only. */
const HOP_COUNT = /^\d+$/;

/** What signs sessions when `BETTER_AUTH_SECRET` is unset. Boot refuses it in production. */
export const DEV_SECRET = 'dev-secret-change-me-in-production';

/** The value `.env.example` ships. Public, so as good as no secret at all. */
export const PLACEHOLDER_SECRET = 'change-me-to-a-long-random-string';

/** The id the OIDC provider is registered under in better-auth, and so the last part of its callback path. */
export const OIDC_PROVIDER_ID = 'oidc';

/** How many variables name a provider: its issuer, client id and client secret. */
const OIDC_REQUIRED_PARTS = 3;

/** The `OIDC_CLIENT_AUTH` values a provider can expect. */
export const OIDC_CLIENT_AUTH_METHODS = ['client_secret_basic', 'client_secret_post'] as const;

/**
 * Reads a millisecond duration from an env value.
 *
 * @param value - Raw env value.
 * @param fallback - Used when the value is unset, not a whole number, or below `min`.
 * @param min - Smallest accepted value.
 * @returns The duration in ms.
 */
function envMs(value: string | undefined, fallback: number, min: number): number {
  const parsed = Number(value?.trim() || Number.NaN);
  const isUsable = Number.isInteger(parsed) && parsed >= min;
  return isUsable ? parsed : fallback;
}

/**
 * Reads an on/off switch variable.
 *
 * @param value - The raw env value.
 * @returns True for 1, true, yes or on, in any case.
 */
function envFlag(value: string | undefined): boolean {
  return value !== undefined && TRUTHY_ENV.has(value.trim().toLowerCase());
}

/**
 * The directory installed server packages and caches live in: `DATA_DIR`, or `./data`.
 *
 * @param [env] - The process environment.
 * @returns The absolute path.
 */
export function dataDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.resolve(env.DATA_DIR ?? DEFAULT_DATA_DIR);
}

/**
 * The port to listen on: `PORT` when it is set, otherwise the one in the stored settings.
 *
 * @param settingsPort - The port from the stored settings.
 * @param [env] - The process environment.
 * @returns The port number.
 * @throws When `PORT` is set to something that is not a port number.
 */
export function listenPort(settingsPort: number, env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.PORT;
  const isUnset = raw === undefined || raw === '';
  if (isUnset) {
    return settingsPort;
  }
  const port = Number(raw);
  const isOutOfRange = Number.isInteger(port) === false || port < 0 || port > MAX_PORT;
  if (isOutOfRange) {
    throw new Error(`PORT is "${raw}", which is not a port number. Set it to a whole number from 0 to ${MAX_PORT}.`);
  }
  return port;
}

/**
 * Tells whether a host is one only this machine can reach.
 *
 * @param host - A bind address (`HOST`), or a URL's hostname.
 * @returns True for localhost, 127.0.0.1 and ::1, bracketed or not.
 */
export function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTS.has(host);
}

/**
 * The interface to bind: `HOST` when it is set, otherwise the one in the stored settings.
 *
 * @param settingsHost - The host from the stored settings.
 * @param [env] - The process environment.
 * @returns The host, or undefined to bind every interface.
 */
export function listenHost(settingsHost: string | undefined, env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env.HOST ?? settingsHost;
}

/**
 * The router's address as a browser reaches it, from `PUBLIC_URL`, e.g. `https://router.example.com`.
 *
 * @param [env] - The process environment.
 * @returns The address without a trailing slash, or undefined when unset.
 * @throws If it is not an http(s) URL.
 */
export function publicUrl(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const configured = env.PUBLIC_URL?.trim().replace(/\/+$/, '') ?? '';
  if (configured === '') {
    return undefined;
  }
  const isMalformed = URL.canParse(configured) === false;
  if (isMalformed) {
    throw new Error(`PUBLIC_URL is not a URL: "${configured}"`);
  }
  const isOtherScheme = HTTP_PROTOCOLS.has(new URL(configured).protocol) === false;
  if (isOtherScheme) {
    throw new Error(`PUBLIC_URL must be an http(s) URL, not "${configured}"`);
  }
  return configured;
}

/**
 * Where a browser reaches the router: the OIDC sign-in starts, returns and lands here, and a remote server's OAuth
 * sign-in comes back here.
 *
 * @param settings - The stored settings, for `port`.
 * @param [env] - The process environment, for `PUBLIC_URL` and `PORT`.
 * @returns `PUBLIC_URL` without a trailing slash, or this router's own localhost address.
 */
export function routerUrl(settings: Pick<SettingsFile, 'port'>, env: NodeJS.ProcessEnv = process.env): string {
  return publicUrl(env) ?? `http://localhost:${listenPort(settings.port, env)}`;
}

/**
 * The code an instance with no account is set up with.
 *
 * @param [env] - The process environment.
 * @returns `SETUP_CODE`, or an empty string when unset: the server then makes one up and logs it.
 */
export function setupCode(env: NodeJS.ProcessEnv = process.env): string {
  return env.SETUP_CODE?.trim() ?? '';
}

/**
 * Whether anyone who can reach an instance with no account may set it up, for a while after it starts. `SETUP_CODE`
 * wins.
 *
 * @param [env] - The process environment.
 * @returns `OPEN_SETUP` as a switch, or `SECRET_DEFAULTS.openSetup`.
 */
export function openSetup(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.OPEN_SETUP === undefined ? SECRET_DEFAULTS.openSetup : envFlag(env.OPEN_SETUP);
}

/** Variables that did something before 4.0 and do nothing now, with what to do instead. */
const RETIRED_VARIABLES: Readonly<Record<string, string>> = {
  SECURE_LOCAL_NET:
    'SECURE_LOCAL_NET does nothing any more. Sign in with a link from the recovery command (node server/src/recover.ts), ' +
    'or through a provider; to let MCP clients in without a key, turn on "Open /mcp without a key" in Settings.',
  I_KNOW_SECURE_LOCAL_NET_IS_PUBLIC: 'I_KNOW_SECURE_LOCAL_NET_IS_PUBLIC does nothing any more. Remove it.',
};

/**
 * Says which variables are still set that no longer do anything.
 *
 * @param [env] - The process environment.
 * @returns One warning per variable.
 */
export function retiredVariableWarnings(env: NodeJS.ProcessEnv = process.env): string[] {
  return Object.entries(RETIRED_VARIABLES)
    .filter(([name]) => (env[name]?.trim() ?? '') !== '')
    .map(([, warning]) => warning);
}

/**
 * Whether the proxied /mcp endpoints take clients without a key: only when the setting is on and the router's address is
 * a private one, so that a router that is moved somewhere public closes them by itself.
 *
 * @param settings - The stored settings.
 * @param [env] - The process environment, for `PUBLIC_URL` and `PORT`.
 * @returns True when they are open.
 */
export function isMcpOpen(settings: SettingsFile, env: NodeJS.ProcessEnv = process.env): boolean {
  return settings.openMcp && isPrivateAddress(routerUrl(settings, env));
}

/**
 * Whether an address is this machine or on a private network.
 *
 * @param url - A URL.
 * @returns True for a private host.
 */
export function isPrivateAddress(url: string): boolean {
  const hostname = new URL(url).hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return isPrivateHost(hostname);
}

/**
 * How far to believe `X-Forwarded-For`, from `TRUST_PROXY`.
 *
 * @param [env] - The process environment.
 * @returns false (the default), true, a hop count, or a value Express's `trust proxy` accepts (`loopback`, a subnet).
 *
 * @remarks
 * The sign-in throttle keys on `req.ip`: behind an untrusted proxy every client shares one budget, and trusting a hop
 * that isn't a proxy lets a client pick its own address.
 *
 * `true` believes every hop, so any client can name its own address; prefer a hop count or a subnet.
 */
export function trustProxy(env: NodeJS.ProcessEnv = process.env): boolean | number | string {
  const value = (env.TRUST_PROXY ?? '').trim();
  const normalised = value.toLowerCase();
  const isOff = value === '' || FALSY_ENV.has(normalised);
  if (isOff) {
    return false;
  }
  if (HOP_COUNT.test(value)) {
    return Number(value);
  }
  return TRUTHY_ENV.has(normalised) ? true : value;
}

/**
 * Whether the router runs as a production build: `NODE_ENV=production`, as `npm start` and the Docker image set it.
 *
 * @param [env] - The process environment.
 * @returns True in production, where GraphiQL is not served and the signing secret must be strong.
 */
export function isProduction(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV === 'production';
}

/**
 * The router token from `MCP_ROUTER_TOKEN`. Boot imports it as an API key, so it keeps working on /mcp, /graphql and
 * /admin/mcp the way an agent's key does.
 *
 * @param [env] - The process environment.
 * @returns The token, or undefined when the variable is unset or empty (compose passes an unset variable as '').
 */
export function envToken(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env.MCP_ROUTER_TOKEN?.trim() || undefined;
}

/**
 * The key an orchestrator such as ai-router manages the router with, from `MCP_ROUTER_API_KEY`. Boot makes it an API
 * key that may manage servers, workspaces and registries with no one signed in, and removes it when the variable is
 * unset.
 *
 * @param [env] - The process environment.
 * @returns The key, or undefined when the variable is unset or empty (compose passes an unset variable as '').
 */
export function envApiKey(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env.MCP_ROUTER_API_KEY?.trim() || undefined;
}

/**
 * Says why a secret must not sign production sessions.
 *
 * @param secret - `BETTER_AUTH_SECRET` as set.
 * @returns The reason, as the end of a sentence ("is not set"), or undefined when it may.
 */
export function describeWeakSecret(secret: string | undefined): string | undefined {
  const isUnset = secret === undefined || secret === '';
  if (isUnset) {
    return 'is not set';
  }
  const isKnownSecret = secret === DEV_SECRET || secret === PLACEHOLDER_SECRET;
  if (isKnownSecret) {
    return 'is a published default';
  }
  const isTooShort = secret.length < SECRET_DEFAULTS.minSecretLength;
  if (isTooShort) {
    return `is shorter than ${SECRET_DEFAULTS.minSecretLength} characters`;
  }
  return undefined;
}

/**
 * `BETTER_AUTH_SECRET` exactly as set, for boot to judge.
 *
 * @param [env] - The process environment.
 * @returns The secret, or undefined when unset.
 */
export function configuredAuthSecret(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env.BETTER_AUTH_SECRET;
}

/**
 * What better-auth signs sessions with.
 *
 * @param [env] - The process environment.
 * @returns `BETTER_AUTH_SECRET`, or the development secret when unset.
 */
export function authSecret(env: NodeJS.ProcessEnv = process.env): string {
  return configuredAuthSecret(env) || DEV_SECRET;
}

/** An OpenID Connect provider to sign in with: heautou, Keycloak, Authentik, ... */
export interface OidcConfig {
  /** The issuer URL, as its discovery document names it: a trailing slash counts. */
  issuer: string;
  clientId: string;
  /** `@better-auth/sso` has no public clients. */
  clientSecret: string;
  /** How the secret is sent. The provider must expect the same. */
  clientAuth: OidcSettings['clientAuth'];
  /** What the login page's button calls the provider. */
  name: string;
}

/**
 * Reads the OIDC provider set in the environment.
 *
 * @param [env] - The process environment.
 * @returns The provider when `OIDC_ISSUER`, `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET` are all set, otherwise null.
 *
 * @remarks
 * `refuseBadAuthConfig` refuses some of the three without the others, and an `OIDC_CLIENT_AUTH` it does not know.
 */
export function oidcConfig(env: NodeJS.ProcessEnv = process.env): OidcConfig | null {
  const issuer = env.OIDC_ISSUER?.trim() ?? '';
  const clientId = env.OIDC_CLIENT_ID?.trim() ?? '';
  const clientSecret = env.OIDC_CLIENT_SECRET?.trim() ?? '';
  const isIncomplete = issuer === '' || clientId === '' || clientSecret === '';
  if (isIncomplete) {
    return null;
  }
  const clientAuth = env.OIDC_CLIENT_AUTH?.trim();
  return {
    issuer,
    clientId,
    clientSecret,
    clientAuth: clientAuth === 'client_secret_post' ? clientAuth : OIDC_DEFAULTS.clientAuth,
    name: env.OIDC_NAME?.trim() || OIDC_DEFAULTS.providerName,
  };
}

/**
 * Idle time before an inbound keep-alive connection is closed: `HTTP_KEEP_ALIVE_TIMEOUT_MS`, or the default.
 *
 * @param [env] - The process environment. `0` never closes an idle connection.
 * @returns The timeout in ms.
 */
export function keepAliveTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  return envMs(env.HTTP_KEEP_ALIVE_TIMEOUT_MS, CONNECTION_DEFAULTS.keepAliveTimeoutMs, 0);
}

/**
 * Idle time before an outbound connection is closed: `HTTP_OUTBOUND_KEEP_ALIVE_TIMEOUT_MS`, or the default.
 *
 * @param [env] - The process environment. The default applies when the value is not a positive whole number.
 * @returns The timeout in ms.
 */
export function outboundKeepAliveTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  return envMs(env.HTTP_OUTBOUND_KEEP_ALIVE_TIMEOUT_MS, CONNECTION_DEFAULTS.outboundKeepAliveTimeoutMs, 1);
}

/**
 * The router's Postgres: `DATABASE_URL`, which must be a postgres:// or postgresql:// URL. Boot reads it first, so a
 * router with no database fails with a sentence before it opens anything.
 *
 * @param [env] - The process environment.
 * @returns The URL, trimmed.
 * @throws When `DATABASE_URL` is unset, empty, or not a Postgres URL.
 */
export function databaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const url = env.DATABASE_URL?.trim() ?? '';
  if (url === '') {
    throw new Error(
      'DATABASE_URL is not set. The router stores its config in Postgres: set it to a postgres:// URL, such as ' +
        'postgres://mcp_router:secret@postgres:5432/mcp_router (docker-compose.yml runs one beside the router).',
    );
  }
  const isOtherScheme = POSTGRES_URL.test(url) === false;
  if (isOtherScheme) {
    // The scheme only: the rest may hold a password.
    const scheme = url.includes('://') ? `${url.split('://')[0]}://` : 'a path';
    throw new Error(
      `DATABASE_URL must be a postgres:// or postgresql:// URL, not ${scheme}. The router runs on Postgres only.`,
    );
  }
  return url;
}

/**
 * How long boot waits for Postgres: `DB_CONNECT_TIMEOUT_MS`, or the default.
 *
 * @param [env] - The process environment. The default applies when the value is not a positive whole number.
 * @returns The timeout in ms.
 */
export function dbConnectTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  return envMs(env.DB_CONNECT_TIMEOUT_MS, DATABASE_DEFAULTS.connectTimeoutMs, 1);
}

/**
 * Refuses a misconfiguration of sign-in before anything opens: the placeholder token, a weak or reused
 * `MCP_ROUTER_API_KEY`, a weak signing secret in production, and half an OIDC setup.
 *
 * @param [env] - The process environment.
 * @throws With a sentence saying what to fix.
 */
export function refuseBadAuthConfig(env: NodeJS.ProcessEnv = process.env): void {
  if (envToken(env) === PLACEHOLDER_TOKEN) {
    throw new Error(
      `MCP_ROUTER_TOKEN is still the placeholder "${PLACEHOLDER_TOKEN}", which would become an API key anyone can ` +
        'guess. Remove it and create an API key in Settings, or set it to a long random value (openssl rand -hex 32).',
    );
  }
  const apiKey = envApiKey(env);
  if (apiKey !== undefined) {
    // It manages the router: a guessable one is a door anyone can open.
    const isTooShort = apiKey.length < SECRET_DEFAULTS.minSecretLength;
    if (isTooShort || apiKey === PLACEHOLDER_TOKEN || apiKey === PLACEHOLDER_SECRET) {
      throw new Error(
        `MCP_ROUTER_API_KEY manages the router, so it must be a random value of at least ` +
          `${SECRET_DEFAULTS.minSecretLength} characters: generate one with \`openssl rand -hex 32\`.`,
      );
    }
    if (apiKey === envToken(env)) {
      throw new Error(
        'MCP_ROUTER_API_KEY and MCP_ROUTER_TOKEN are the same value. MCP_ROUTER_TOKEN only reaches /mcp; give it a ' +
          'value of its own, or unset it.',
      );
    }
  }
  if (isProduction(env)) {
    // A known or guessable secret lets anyone forge a session.
    const weakness = describeWeakSecret(configuredAuthSecret(env));
    if (weakness !== undefined) {
      throw new Error(
        `BETTER_AUTH_SECRET ${weakness}. Set a strong random value: generate one with \`openssl rand -hex 32\`.`,
      );
    }
  }
  // Half an OIDC setup leaves the sign-in page without its button and no clue why.
  const issuer = env.OIDC_ISSUER?.trim() ?? '';
  const clientId = env.OIDC_CLIENT_ID?.trim() ?? '';
  const clientSecret = env.OIDC_CLIENT_SECRET?.trim() ?? '';
  const parts = [issuer, clientId, clientSecret].filter((part) => part !== '');
  const isHalfSet = parts.length > 0 && parts.length < OIDC_REQUIRED_PARTS;
  if (isHalfSet) {
    throw new Error(
      'OIDC_ISSUER, OIDC_CLIENT_ID and OIDC_CLIENT_SECRET go together: set all three to sign in with an OIDC provider, ' +
        'or none. A public client, with no secret, is not supported: make it a confidential one at the provider.',
    );
  }
  const isBadIssuer = issuer !== '' && URL.canParse(issuer) === false;
  if (isBadIssuer) {
    throw new Error(`OIDC_ISSUER is not a URL: ${issuer}`);
  }
  const clientAuth = env.OIDC_CLIENT_AUTH?.trim() ?? '';
  const isKnownClientAuth = OIDC_CLIENT_AUTH_METHODS.some((method) => method === clientAuth);
  const isUnknownClientAuth = clientAuth !== '' && isKnownClientAuth === false;
  if (isUnknownClientAuth) {
    throw new Error(`OIDC_CLIENT_AUTH must be one of ${OIDC_CLIENT_AUTH_METHODS.join(', ')}.`);
  }
}
