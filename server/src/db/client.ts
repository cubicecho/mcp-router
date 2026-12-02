import { fileURLToPath } from 'node:url';
import { connectionOptions } from '@cubicecho/server-kit/db';
import type { PgAsyncDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { POOL_DEFAULTS } from '../core/defaults.ts';
import { relations } from './relations.ts';

/**
 * The committed migrations, in the server package's `drizzle/` folder, two levels up from this module's `src/db/`.
 */
export const MIGRATIONS_FOLDER = fileURLToPath(new URL('../../drizzle', import.meta.url));

/** The Drizzle client. postgres-js in the router; tests pass PGlite, which runs the same SQL. */
export type DB = PgAsyncDatabase<PgQueryResultHKT, typeof relations>;
/** The transaction a multi-row write runs in. */
export type Transaction = Parameters<Parameters<DB['transaction']>[0]>[0];

/** The router's database, and what boot and shutdown do with it. */
export interface Database {
  /** The Drizzle client every query goes through. */
  db: DB;
  /** Where it is, for the boot log, with no password in it. */
  location: string;
  /** Applies the committed migrations. */
  ensureSchema: () => Promise<void>;
  /** Closes it after the server has drained. */
  close: () => Promise<void>;
}

/** Options for {@link openDatabase}. */
export interface OpenOptions {
  /**
   * Whether TLS is forced on for a remote host. Production only, so a developer's remote test database without TLS
   * still works locally.
   */
  isProduction: boolean;
}

/**
 * Opens postgres-js against the router's Postgres. Nothing connects until the first query, so boot waits for it
 * with `prepareDatabase`.
 *
 * @param connectionString - A postgres:// URL, already checked by `databaseUrl` in env.ts.
 * @param options - How to open it.
 * @returns The database, not yet migrated.
 */
export function openDatabase(connectionString: string, options: OpenOptions): Database {
  const db = drizzle({
    connection: { url: connectionString, ...connectionOptions(connectionString, options.isProduction) },
    relations,
  });
  const url = new URL(connectionString);
  return {
    db,
    location: `postgres ${url.hostname}${url.pathname}`,
    ensureSchema: async () => {
      await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
    },
    close: () => db.$client.end({ timeout: POOL_DEFAULTS.closeTimeoutSeconds }),
  };
}
