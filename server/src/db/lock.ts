import { connectionOptions } from '@cubicecho/server-kit/db';
import { type DatabaseLockError, holdPostgresLock, type ReleaseLock } from '@cubicecho/server-kit/lock';
import { ROUTER_TITLE } from '@mcp-router/shared';
import pg from 'pg';
import { POOL_DEFAULTS } from '../core/defaults.ts';

/** What the lock is on. The same in every version, or two versions of the router run side by side. */
const LOCK_KEY = 'mcp-router';

/**
 * Makes this router the only one using its database. It keeps the config, the child processes and the OAuth flows in
 * memory, so a second copy would spawn every server again and lose the other's sign-ins.
 *
 * @param connectionString - The same postgres:// URL the pool uses.
 * @param isProduction - Whether TLS is forced on for a remote host, as it is for the pool.
 * @param onLost - Called once if the lock's connection drops. It must end the process without writing anything more.
 * @returns What lets the lock go, called last at shutdown.
 * @throws {@link DatabaseLockError} when another router holds the lock, or the connection drops as it is taken.
 */
export function holdDatabaseLock(
  connectionString: string,
  isProduction: boolean,
  onLost: (error: DatabaseLockError) => void,
): Promise<ReleaseLock> {
  const forcesTls = connectionOptions(connectionString, isProduction).ssl !== undefined;
  // A client of its own, never one from a pool, with keepAlive so a dead connection is noticed.
  const session = new pg.Client({
    connectionString,
    keepAlive: true,
    keepAliveInitialDelayMillis: POOL_DEFAULTS.lockKeepAliveDelayMs,
    // postgres-js's 'require': encrypted, certificate not checked.
    ...(forcesTls ? { ssl: { rejectUnauthorized: false } } : {}),
  });
  return holdPostgresLock(session, {
    app: ROUTER_TITLE,
    key: LOCK_KEY,
    advice: 'Stop the other router first, or give this one a database of its own.',
    onLost,
  });
}
