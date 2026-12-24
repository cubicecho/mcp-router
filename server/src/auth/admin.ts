import type { SetupGate } from '@cubicecho/server-kit/auth';
import { conflict, notFound } from '@cubicecho/server-kit/graphql';
import { and, asc, eq, exists, ne, sql } from 'drizzle-orm';
import type { DB } from '../db/client.ts';
import { accounts } from '../db/tables/accounts.ts';
import { apikeys } from '../db/tables/apikeys.ts';
import { sessions } from '../db/tables/sessions.ts';
import { Role, type User, users } from '../db/tables/users.ts';

/** The account SECURE_LOCAL_NET signed everyone in as, before 4.0. Boot retires it. */
export const LOCAL_ADMIN_EMAIL = 'local-admin@mcp-router.invalid';
/** Where it goes when it is the only account, and so the owner's. `.invalid` reaches no inbox. */
const OWNER_EMAIL = 'owner@mcp-router.invalid';

/** The advisory lock held while the admin is chosen: an arbitrary number no other lock in the database uses. */
const ADMIN_LOCK = 4_203_602;

/** A transaction on the database. */
type Transaction = Parameters<Parameters<DB['transaction']>[0]>[0];

/**
 * Takes the lock under which the admin is chosen: of two at once, neither would see the other's claim otherwise.
 *
 * @param tx - The transaction, which holds it.
 */
async function lockAdmin(tx: Transaction): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(${ADMIN_LOCK})`);
}

/**
 * Tells whether anyone is an admin.
 *
 * @param tx - The transaction.
 * @returns True when one is.
 */
async function hasAdmin(tx: Transaction): Promise<boolean> {
  const [admin] = await tx.select({ id: users.id }).from(users).where(eq(users.role, Role.Admin)).limit(1);
  return admin !== undefined;
}

/**
 * Refuses to go on when a person is the only admin.
 *
 * @param tx - The transaction, holding the admin lock.
 * @param userId - The person about to stop being an admin.
 * @throws CONFLICT when nobody else is one.
 */
async function requireOtherAdmin(tx: Transaction, userId: string): Promise<void> {
  const [other] = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.role, Role.Admin), ne(users.id, userId)))
    .limit(1);
  if (other === undefined) {
    throw conflict('Someone has to be the admin. Make another person an admin first.');
  }
}

/**
 * Makes a new account an admin when no person is one.
 *
 * @param db - The database.
 * @param userId - The account just created.
 */
export async function claimFirstAdmin(db: DB, userId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await lockAdmin(tx);
    const isFirst = (await hasAdmin(tx)) === false;
    if (isFirst) {
      await tx.update(users).set({ role: Role.Admin }).where(eq(users.id, userId));
    }
  });
}

/**
 * Retires the account SECURE_LOCAL_NET signed everyone in as, once, on the first boot of 4.0: whoever was on that network
 * held its sessions, so they end. When the account is the only one, it is the owner's: it keeps the admin role under
 * another address, for the recovery command to sign in to. Otherwise it becomes a user, and the first who signed in
 * through a provider becomes the admin when nobody else is.
 *
 * @param db - The database.
 * @returns What became of it, or null when there was none.
 *
 * @remarks
 * The account itself stays, with the API keys made with it, which MCP clients go on using.
 */
export async function retireLocalAdmin(db: DB): Promise<'owner' | 'user' | null> {
  return db.transaction(async (tx) => {
    await lockAdmin(tx);
    const [local] = await tx.select({ id: users.id }).from(users).where(eq(users.email, LOCAL_ADMIN_EMAIL));
    if (local === undefined) {
      return null;
    }
    await tx.delete(sessions).where(eq(sessions.userId, local.id));
    const [other] = await tx.select({ id: users.id }).from(users).where(ne(users.id, local.id)).limit(1);
    if (other === undefined) {
      await tx.update(users).set({ email: OWNER_EMAIL, name: 'Owner', role: Role.Admin }).where(eq(users.id, local.id));
      return 'owner';
    }
    await tx.update(users).set({ role: Role.User }).where(eq(users.id, local.id));
    if (await hasAdmin(tx)) {
      return 'user';
    }
    const signedIn = tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.userId, users.id));
    const [first] = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(ne(users.id, local.id), exists(signedIn)))
      .orderBy(asc(users.createdAt), asc(users.id))
      .limit(1);
    if (first !== undefined) {
      await tx.update(users).set({ role: Role.Admin }).where(eq(users.id, first.id));
    }
    return 'user';
  });
}

/**
 * Finds whom the recovery command signs in: the oldest admin.
 *
 * @param db - The database.
 * @returns Their id and address, or null when nobody is an admin.
 */
export async function firstAdmin(db: DB): Promise<{ id: string; email: string } | null> {
  const [admin] = await db
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(eq(users.role, Role.Admin))
    .orderBy(asc(users.createdAt), asc(users.id))
    .limit(1);
  return admin ?? null;
}

/**
 * Whether anyone has an account yet.
 *
 * @param db - The database.
 * @returns True once the first account exists.
 */
export async function hasUsers(db: DB): Promise<boolean> {
  const [row] = await db.select({ id: users.id }).from(users).limit(1);
  return row !== undefined;
}

/**
 * Whether a caller may change how people sign in: pair or unpair a provider, and see its issuer.
 *
 * @param db - The database.
 * @param userId - The signed-in user, or null.
 * @param gate - How the instance is set up, which answers for the caller `gate.as` runs for.
 * @returns True for the admin, or, while there are no accounts, for whoever may set the instance up. Once anyone has one, a stranger could otherwise
 * point sign-in at a provider of their own and, with accounts linked by address, sign in as any existing one.
 */
export async function mayChangeSignIn(db: DB, userId: string | null, gate: SetupGate): Promise<boolean> {
  if (userId !== null) {
    const [user] = await db.select({ role: users.role }).from(users).where(eq(users.id, userId));
    if (user?.role === Role.Admin) {
      return true;
    }
  }
  return (await hasUsers(db)) === false && gate.isAdmitted();
}

/**
 * Gives a person a role.
 *
 * @param db - The database.
 * @param userId - The person.
 * @param role - Their new role. It takes effect on their next request.
 * @returns The person.
 * @throws NOT_FOUND for nobody, BAD_USER_INPUT for the local admin, CONFLICT for demoting the last admin.
 */
export async function setUserRole(db: DB, userId: string, role: Role): Promise<User> {
  return db.transaction(async (tx) => {
    await lockAdmin(tx);
    const [user] = await tx.select().from(users).where(eq(users.id, userId));
    if (user === undefined) {
      throw notFound(`No user with id "${userId}".`);
    }
    if (role !== Role.Admin) {
      await requireOtherAdmin(tx, userId);
    }
    const [updated] = await tx.update(users).set({ role }).where(eq(users.id, userId)).returning();
    return updated ?? user;
  });
}

/**
 * Deletes a person's account, with their sessions, provider links and API keys, which stop working on their next
 * request.
 *
 * @param db - The database.
 * @param userId - The person.
 * @throws NOT_FOUND for nobody.
 * @throws CONFLICT for the last admin.
 *
 * @remarks
 * Someone a provider still lets in gets a new account when they sign in again.
 */
export async function deleteUser(db: DB, userId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await lockAdmin(tx);
    const [user] = await tx.select({ id: users.id, role: users.role }).from(users).where(eq(users.id, userId));
    if (user === undefined) {
      throw notFound(`No user with id "${userId}".`);
    }
    if (user.role === Role.Admin) {
      await requireOtherAdmin(tx, userId);
    }
    // Sessions and provider links cascade from the account. A key's `reference_id` is no foreign key,
    // but text that holds the id as the account's row prints it.
    await tx.delete(apikeys).where(eq(apikeys.referenceId, user.id));
    await tx.delete(users).where(eq(users.id, userId));
  });
}
