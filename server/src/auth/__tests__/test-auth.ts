// Credentials for tests: the real better-auth over the test database, with no provider. A test signs the operator in
// or mints an API key the way the router does, and sends it as it would.

import { createSetupGate } from '@cubicecho/server-kit/auth';
import { eq } from 'drizzle-orm';
import type { DB } from '../../db/client.ts';
import { Role, users } from '../../db/tables/users.ts';
import { type AuthHost, createAuthHost } from '../auth-host.ts';
import { createKey } from '../keys.ts';

/** The address every test router is at. */
export const TEST_ROUTER_URL = 'http://localhost:3000';

/** What test instances sign with: long enough for production's check, and never a real secret. */
const TEST_SECRET = 'test-secret-for-the-router-tests-only-0123456789';

/**
 * Builds an auth host over a test database. Migrations must have run.
 *
 * @param db - The test database.
 * @param [baseUrl] - The router's address.
 * @returns The host, whose OIDC providers are the database's.
 */
export function createTestAuthHost(db: DB, baseUrl: string = TEST_ROUTER_URL): AuthHost {
  return createAuthHost(db, {
    baseUrl: () => baseUrl,
    secret: TEST_SECRET,
    // Open, so a test makes accounts as a provider's sign-in would.
    setupGate: createSetupGate({ open: true, startedAt: new Date() }),
  });
}

/** A signed-in operator, as the UI holds it. */
export interface TestOperator {
  /** The session, for `Authorization: Bearer`. */
  token: string;
  userId: string;
}

/** The address of the admin every test signs in as. */
export const TEST_ADMIN_EMAIL = 'admin@router.test';

/**
 * Signs the test admin in, making the account the first time.
 *
 * @param db - The test database.
 * @param authHost - The host.
 * @returns The session.
 */
export async function signInTestOperator(db: DB, authHost: AuthHost): Promise<TestOperator> {
  const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.email, TEST_ADMIN_EMAIL));
  const [made] = existing
    ? [existing]
    : await db
        .insert(users)
        .values({ email: TEST_ADMIN_EMAIL, name: 'Test admin', role: Role.Admin })
        .returning({ id: users.id });
  const userId = made?.id ?? '';
  const { internalAdapter } = await authHost.current().$context;
  const { token } = await internalAdapter.createSession(userId);
  return { token, userId };
}

/**
 * Mints an API key, as the operator does in Settings.
 *
 * @param db - The test database.
 * @param authHost - The host.
 * @param [name] - What to call it.
 * @returns The key, for `x-api-key` or `Authorization: Bearer`.
 */
export async function mintTestKey(db: DB, authHost: AuthHost, name = 'test agent'): Promise<string> {
  const { userId } = await signInTestOperator(db, authHost);
  const { key } = await createKey(db, authHost.current(), { userId, name, expiresInDays: null, canManage: true });
  return key;
}
