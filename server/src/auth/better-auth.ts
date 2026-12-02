import { apiKey } from '@better-auth/api-key';
import { authPreset, createSetupGate, type SetupGate, signInPlugins } from '@cubicecho/server-kit/auth';
import { API_KEY_DEFAULTS, ROUTER_TITLE } from '@mcp-router/shared';
import { betterAuth } from 'better-auth';
import { authSecret, type OidcConfig } from '../config/env.ts';
import type { DB } from '../db/client.ts';
import { accounts, apikeys, sessions, ssoProviders, users, verifications } from '../db/schema.ts';
import { Role } from '../db/tables/users.ts';
import { claimFirstAdmin, mayChangeSignIn } from './admin.ts';

/** What every key the router mints starts with, so a leaked one is recognisable as the router's. */
export const KEY_PREFIX = 'mcpr_';

/**
 * What better-auth logs when a presented API key does not hold. A refused key is an ordinary 401 here (and every
 * bearer that is not a session is tried as a key), so it is not logged.
 */
const REFUSED_KEY_LOG = 'Failed to validate API key';

/** A level better-auth logs at. */
type AuthLogLevel = 'debug' | 'info' | 'warn' | 'error';

/** Where each of better-auth's levels is written. */
const WRITE_BY_LEVEL: Readonly<Record<AuthLogLevel, (...line: unknown[]) => void>> = {
  debug: console.log,
  info: console.log,
  warn: console.warn,
  error: console.error,
};

/**
 * Writes better-auth's log lines with the `[auth]` tag, leaving out refused API keys.
 *
 * @param level - better-auth's level.
 * @param message - The line.
 * @param args - What better-auth logs with it.
 */
function logAuth(level: AuthLogLevel, message: string, ...args: unknown[]): void {
  if (message.startsWith(REFUSED_KEY_LOG)) {
    return;
  }
  WRITE_BY_LEVEL[level](`[auth] ${message}`, ...args);
}

/** Who better-auth's instance is for: the router's address, and test overrides. */
export interface AuthOptions {
  /**
   * Where a browser reaches the router (`routerUrl`): the OIDC callback is served under it, and sign-ins land on its
   * pages.
   */
  baseUrl: string;
  /**
   * What better-auth signs with.
   *
   * @defaultValue `authSecret()`
   */
  secret?: string;
  /**
   * The environment's OIDC provider (`oidcConfig()`), or null for none, which deletes its row. Only index.ts passes it, so
   * an instance built to describe the GraphQL fields never touches the real one's row.
   */
  pinned?: OidcConfig | null;
  /**
   * How an instance with no account is set up. Only index.ts passes the operator's.
   * @defaultValue one with a code nobody is told
   */
  setupGate?: SetupGate;
}

/**
 * Builds the better-auth instance. Server code calls `auth.api.*`, and of its REST routes only the two legs of an OIDC
 * sign-in are mounted.
 *
 * @param db - The database users, sessions, API keys and OIDC providers are kept in.
 * @param options - The router's address, and test overrides.
 * @returns The auth instance.
 */
export function createAuth(
  db: DB,
  {
    baseUrl,
    secret = authSecret(),
    pinned,
    setupGate = createSetupGate({ open: false, startedAt: new Date() }),
  }: AuthOptions,
) {
  const preset = authPreset({
    db,
    tables: {
      user: users,
      session: sessions,
      account: accounts,
      verification: verifications,
      apikey: apikeys,
      ssoProvider: ssoProviders,
    },
    secret,
    serverUrl: baseUrl,
    appUrl: baseUrl,
  });
  const auth = betterAuth({
    ...preset,
    // So a session carries its user's role, and reading the caller costs one lookup.
    user: { ...preset.user, additionalFields: { role: { type: 'string', input: false, defaultValue: Role.User } } },
    // Every way an account is made goes through better-auth's adapter, so this is where the first becomes admin.
    databaseHooks: { user: { create: { after: async (user) => claimFirstAdmin(db, user.id) } } },
    logger: { log: logAuth },
    plugins: [
      ...signInPlugins({
        appUrl: baseUrl,
        // The router sends no email.
        deliver: undefined,
        setup: setupGate,
        oidc: {
          clientName: ROUTER_TITLE,
          canPair: ({ userId }) => mayChangeSignIn(db, userId, setupGate),
          ...(pinned === undefined ? {} : { pinned }),
        },
      }),
      // Machine callers. Keys live in Postgres (the default storage), so they survive restarts. The plugin's per-key
      // rate limit (10 a day by default) would starve an MCP client, so it is off.
      apiKey({
        enableMetadata: true,
        defaultPrefix: KEY_PREFIX,
        defaultKeyLength: API_KEY_DEFAULTS.lengthChars,
        rateLimit: { enabled: false },
        maximumNameLength: API_KEY_DEFAULTS.nameMaxChars,
        keyExpiration: { maxExpiresIn: API_KEY_DEFAULTS.maxExpiresInDays },
      }),
    ],
  });
  // With the instance whose first account it decides, so a page is never told about another gate than the one checked.
  return Object.assign(auth, { setupGate });
}

/** The better-auth instance `createAuth` builds. */
export type Auth = ReturnType<typeof createAuth>;

/** Who a live session belongs to. */
export interface SessionUser {
  userId: string;
  role: Role;
}

/**
 * Reads who a request's session belongs to.
 *
 * @param auth - The auth instance.
 * @param headers - The request's headers, carrying `Authorization: Bearer`.
 * @returns The user and their role, or null when there is no live session.
 */
export async function sessionUser(auth: Auth, headers: Headers): Promise<SessionUser | null> {
  const session = await auth.api.getSession({ headers });
  if (session === null) {
    return null;
  }
  const role = session.user.role === Role.Admin ? Role.Admin : Role.User;
  return { userId: session.user.id, role };
}
