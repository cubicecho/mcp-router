import { and, asc, eq, exists, ne, sql } from 'drizzle-orm';
import type { DB } from '../db/client.ts';
import { accounts } from '../db/tables/accounts.ts';
import { sessions } from '../db/tables/sessions.ts';
import { Role, users } from '../db/tables/users.ts';
import { LOCAL_ADMIN_EMAIL } from './trusted-network.ts';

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
 * Tells whether a person is the admin. The local admin is no person: its account stands for a network.
 *
 * @param tx - The transaction.
 * @returns True when one is.
 */
async function hasAdmin(tx: Transaction): Promise<boolean> {
  const [admin] = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.role, Role.Admin), ne(users.email, LOCAL_ADMIN_EMAIL)))
    .limit(1);
  return admin !== undefined;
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
    if ((await hasAdmin(tx)) === false) {
      await tx.update(users).set({ role: Role.Admin }).where(eq(users.id, userId));
    }
  });
}

/**
 * Ends what a trusted network gave out, for a router that no longer trusts one: the local admin's sessions end and it is
 * no admin any more, or whoever was on that network would stay one. With no person the admin, the first who signed in
 * through a provider becomes it.
 *
 * @param db - The database.
 *
 * @remarks
 * The account itself stays: without any, anyone could pair a provider with a router that is already in use. So do the
 * API keys made with it, which MCP clients go on using.
 */
export async function endLocalAdmin(db: DB): Promise<void> {
  await db.transaction(async (tx) => {
    await lockAdmin(tx);
    const [local] = await tx
      .update(users)
      .set({ role: Role.User })
      .where(eq(users.email, LOCAL_ADMIN_EMAIL))
      .returning({ id: users.id });
    if (local === undefined) {
      return;
    }
    await tx.delete(sessions).where(eq(sessions.userId, local.id));
    if (await hasAdmin(tx)) {
      return;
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
  });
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
 * @returns True for the admin, or for anyone while there are no accounts. Once anyone has one, a stranger could otherwise
 * point sign-in at a provider of their own and, with accounts linked by address, sign in as any existing one.
 */
export async function mayChangeSignIn(db: DB, userId: string | null): Promise<boolean> {
  if (userId !== null) {
    const [user] = await db.select({ role: users.role }).from(users).where(eq(users.id, userId));
    if (user?.role === Role.Admin) {
      return true;
    }
  }
  return (await hasUsers(db)) === false;
}
