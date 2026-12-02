import type { DB } from '../db/client.ts';
import { type Auth, type AuthOptions, createAuth } from './better-auth.ts';

// better-auth fixes its address when it is created; the router's comes from the environment (`PUBLIC_URL`), so it is
// built once. Requests ask this host for it, so tests can hand them another. Sessions, keys and OIDC providers are rows
// in Postgres, and pairing a provider needs no rebuild.

/** Where the current auth instance is. */
export interface AuthHost {
  /** The auth instance to use for this request. */
  current(): Auth;
  /** The router's address `current()` was built with. */
  baseUrl(): string;
}

/** What a host builds each instance with. */
export interface AuthHostOptions extends Omit<AuthOptions, 'baseUrl'> {
  /** The router's address (`routerUrl`). */
  baseUrl: string;
}

/**
 * Builds a host, with its first instance.
 *
 * @param db - The database.
 * @param options - Where the router's address comes from, the environment's provider, and test overrides.
 * @returns The host.
 */
export function createAuthHost(db: DB, { baseUrl, ...rest }: AuthHostOptions): AuthHost {
  const auth = createAuth(db, { ...rest, baseUrl });
  return {
    current: () => auth,
    baseUrl: () => baseUrl,
  };
}
