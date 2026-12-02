import type { DB } from '../db/client.ts';
import { type Auth, type AuthOptions, createAuth } from './better-auth.ts';

// better-auth fixes its address when it is created, and the router's is a setting (`publicUrl`), so changing it while the
// router runs means a new instance and every request asks this host. Sessions, keys and OIDC providers are rows in
// Postgres, so a rebuild signs nobody out, and pairing a provider needs none.

/** Where the current auth instance is. */
export interface AuthHost {
  /** The auth instance to use for this request. */
  current(): Auth;
  /** The router's address `current()` was built with. */
  baseUrl(): string;
  /** Builds a new instance when the router's address is another one than `current()` was built with. */
  refresh(): void;
}

/** What a host builds each instance with. */
export interface AuthHostOptions extends Omit<AuthOptions, 'baseUrl'> {
  /** Reads the router's address (`routerUrl`) at each build. */
  baseUrl: () => string;
}

/**
 * Builds a host, with its first instance.
 *
 * @param db - The database.
 * @param options - Where the router's address comes from, the environment's provider, and test overrides.
 * @returns The host.
 */
export function createAuthHost(db: DB, { baseUrl, ...rest }: AuthHostOptions): AuthHost {
  const build = (url: string) => ({ url, auth: createAuth(db, { ...rest, baseUrl: url }) });
  let built = build(baseUrl());
  return {
    current: () => built.auth,
    baseUrl: () => built.url,
    refresh() {
      const url = baseUrl();
      if (url !== built.url) {
        built = build(url);
      }
    },
  };
}
