import { defaultKeyHasher } from '@better-auth/api-key';
import { conflict, notFound } from '@cubicecho/server-kit/graphql';
import { API_KEY_DEFAULTS, SECONDS_PER_DAY } from '@mcp-router/shared';
import { and, desc, eq, type SQL, sql } from 'drizzle-orm';
import { CALLER_AGENT } from '../core/context.ts';
import { isRecord } from '../core/is-record.ts';
import type { DB } from '../db/client.ts';
import { type ApiKeyRow, apikeys } from '../db/tables/apikeys.ts';
import { users } from '../db/tables/users.ts';
import type { Auth } from './better-auth.ts';

// API keys for machine callers: agents, MCP clients, scripts. better-auth's api-key plugin mints and checks them and
// stores only their hash. Keys are made only from a session (permissions.ts), so a leaked key can't mint its
// successor. Listing and revoking are plain reads and deletes on the table; deleting the row is the revocation.

/** Who owns a key carried over from the old router token: no account, the router itself. */
export const IMPORTED_KEY_OWNER = 'router';

/** Where an imported key came from. */
export const ImportedFrom = {
  /** `auth_token` in the settings table: the token the router generated, or a config file's. */
  Settings: 'settings',
  /** The `MCP_ROUTER_TOKEN` environment variable. */
  Env: 'env',
  /** The `MCP_ROUTER_API_KEY` environment variable: the key that manages the router with no one signed in. */
  AdminEnv: 'admin-env',
} as const;
/** One of the values in {@link ImportedFrom}. */
export type ImportedFrom = (typeof ImportedFrom)[keyof typeof ImportedFrom];

/** What each imported key is called in the list. */
const IMPORTED_NAMES: Readonly<Record<ImportedFrom, string>> = {
  [ImportedFrom.Settings]: 'Imported router token',
  [ImportedFrom.Env]: 'MCP_ROUTER_TOKEN',
  [ImportedFrom.AdminEnv]: 'MCP_ROUTER_API_KEY',
};

/** An API key as the operator sees it. Never the key itself, which exists only in the answer to `createApiKey`. */
export interface ApiKeySummary {
  id: string;
  name: string;
  /** The key's first characters, to tell keys apart. */
  start: string | null;
  createdAt: Date;
  /** Null for a key that never expires. */
  expiresAt: Date | null;
  /** When the key last authenticated a request. */
  lastUsedAt: Date | null;
  /** Where a key carried over from the old router token came from, or null for one made in the UI. */
  importedFrom: ImportedFrom | null;
  /** Whether it may manage servers, workspaces and registries. */
  canManage: boolean;
  /** Whose it is, by address. Null for one carried over from the old router token. */
  ownerEmail: string | null;
  /** Whether `MCP_ROUTER_API_KEY` sets it: it changes and goes with the variable, and can't be revoked here. */
  fromEnvironment: boolean;
}

/** A key just made: the only time its plaintext exists. */
export interface CreatedApiKey {
  /** The whole key, for the caller to send as `x-api-key` or `Authorization: Bearer`. Never stored or logged. */
  key: string;
  apiKey: ApiKeySummary;
}

/** The scope an admin may give a key: managing servers, workspaces and registries. */
const MANAGE_SCOPE = 'manage-servers';

/**
 * Reads a key's metadata.
 *
 * @param metadata - As stored, or as the plugin parsed it. Some plugin versions double-encode it, so it is parsed
 * defensively.
 * @returns The fields, none for metadata that does not parse.
 */
function metadataOf(metadata: unknown): Record<string, unknown> {
  let parsed: unknown = metadata;
  // At most twice: once for the column, once more for a double-encoded value.
  for (let depth = 0; depth < 2 && typeof parsed === 'string'; depth++) {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return {};
    }
  }
  return isRecord(parsed) ? parsed : {};
}

/**
 * Reads where an imported key came from.
 *
 * @param metadata - The key's metadata.
 * @returns The source, or null for a key made in the UI.
 */
function importedFrom(metadata: unknown): ImportedFrom | null {
  const source = metadataOf(metadata).imported;
  return Object.values(ImportedFrom).find((from) => from === source) ?? null;
}

/**
 * Whether a key is the one `MCP_ROUTER_API_KEY` sets.
 *
 * @param referenceId - Who owns it.
 * @param metadata - Its metadata.
 * @returns True for the router's own key from that variable. It may manage servers with no admin behind it.
 */
export function isEnvironmentKey(referenceId: string, metadata: unknown): boolean {
  return referenceId === IMPORTED_KEY_OWNER && importedFrom(metadata) === ImportedFrom.AdminEnv;
}

/**
 * Whether an admin gave a key the scope to manage servers.
 *
 * @param metadata - The key's metadata.
 * @returns True when it has the scope. It counts only while the key's owner is an admin.
 */
export function hasManageScope(metadata: unknown): boolean {
  const { scopes } = metadataOf(metadata);
  return Array.isArray(scopes) && scopes.includes(MANAGE_SCOPE);
}

/**
 * Describes a key row.
 *
 * @param row - The row.
 * @param ownerEmail - Whose it is.
 * @returns What the UI lists.
 */
function summarize(row: ApiKeyRow, ownerEmail: string | null): ApiKeySummary {
  return {
    id: row.id,
    name: row.name ?? '',
    start: row.start,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    lastUsedAt: row.lastRequest,
    importedFrom: importedFrom(row.metadata),
    canManage: hasManageScope(row.metadata),
    ownerEmail,
    fromEnvironment: isEnvironmentKey(row.referenceId, row.metadata),
  };
}

/** What a new key is made with. */
export interface NewKey {
  /** The person making it. */
  userId: string;
  /** What to call it. */
  name: string;
  /** Days until it stops working; null never. */
  expiresInDays: number | null;
  /** Whether it may manage servers. The caller checks that an admin asks. */
  canManage: boolean;
}

/**
 * Mints a key.
 *
 * @param db - The database, to read the stored row back.
 * @param auth - The auth instance, whose api-key plugin mints it.
 * @param input - Who makes it, its name and its lifetime.
 * @returns The key, once, and what is stored about it.
 *
 * @remarks
 * Minted server-side, with no headers, so the server-only fields (the owner, the rate limit) can be set.
 */
export async function createKey(
  db: DB,
  auth: Auth,
  { userId, name, expiresInDays, canManage }: NewKey,
): Promise<CreatedApiKey> {
  const created = await auth.api.createApiKey({
    body: {
      userId,
      name,
      metadata: { kind: CALLER_AGENT, ...(canManage ? { scopes: [MANAGE_SCOPE] } : {}) },
      rateLimitEnabled: false,
      expiresIn: expiresInDays === null ? null : expiresInDays * SECONDS_PER_DAY,
    },
  });
  const [found] = await keyRows(db, eq(apikeys.id, created.id));
  if (found === undefined) {
    throw new Error(`The API key "${name}" was minted but its row is missing.`);
  }
  return { key: created.key, apiKey: found };
}

/**
 * Reads keys with whose they are, newest first.
 *
 * @param db - The database.
 * @param [where] - Which. All of them when left out.
 * @returns What the UI lists of each.
 */
async function keyRows(db: DB, where?: SQL): Promise<ApiKeySummary[]> {
  const rows = await db
    .select({ key: apikeys, email: users.email })
    .from(apikeys)
    // `reference_id` is text: a user's id, or the router itself.
    .leftJoin(users, eq(sql`${users.id}::text`, apikeys.referenceId))
    .where(where)
    .orderBy(desc(apikeys.createdAt));
  return rows.map(({ key, email }) => summarize(key, email));
}

/** Whose keys a person may see and revoke. */
export interface KeyAccess {
  userId: string;
  /** An admin sees and revokes everyone's. */
  isAdmin: boolean;
}

/**
 * Lists the keys a person may see.
 *
 * @param db - The database.
 * @param access - Who asks.
 * @returns Their own, or everyone's for an admin, newest first.
 */
export function listKeys(db: DB, { userId, isAdmin }: KeyAccess): Promise<ApiKeySummary[]> {
  return keyRows(db, isAdmin ? undefined : eq(apikeys.referenceId, userId));
}

/**
 * Revokes a key: deletes its row, so it stops working on its next request.
 *
 * @param db - The database.
 * @param id - The key.
 * @param access - Who asks.
 * @throws NOT_FOUND when there is no such key, or it is someone else's and the caller is no admin.
 */
export async function revokeKey(db: DB, id: string, { userId, isAdmin }: KeyAccess): Promise<void> {
  const isTheirs = isAdmin ? undefined : eq(apikeys.referenceId, userId);
  const [target] = await db
    .select({ referenceId: apikeys.referenceId, metadata: apikeys.metadata })
    .from(apikeys)
    .where(and(eq(apikeys.id, id), isTheirs));
  if (target !== undefined && isEnvironmentKey(target.referenceId, target.metadata)) {
    throw conflict(
      'MCP_ROUTER_API_KEY sets this key, and it would come back at the next start. Unset the variable and restart ' +
        'the router to remove it, or change its value to replace it.',
    );
  }
  const deleted = await db
    .delete(apikeys)
    .where(and(eq(apikeys.id, id), isTheirs))
    .returning({ id: apikeys.id });
  const isUnknown = deleted.length === 0;
  if (isUnknown) {
    throw notFound(`No API key with id "${id}".`);
  }
}

/**
 * Carries the old router token over as an API key with that exact value, so MCP clients configured with it keep
 * working.
 *
 * @param db - The database.
 * @param token - The token as it was configured.
 * @param from - Where it was configured.
 * @returns True when a key was made, false when one with that value already exists.
 *
 * @remarks
 * Written straight to the table, hashed the way the plugin hashes, because the plugin only mints keys of its own. Owned
 * by {@link IMPORTED_KEY_OWNER}, not a person, so importing makes no account and a new router can still be paired
 * from its login page. Idempotent: the hash is unique.
 */
export async function importToken(db: DB, token: string, from: ImportedFrom): Promise<boolean> {
  const hash = await defaultKeyHasher(token);
  const inserted = await db
    .insert(apikeys)
    .values({
      name: IMPORTED_NAMES[from],
      start: token.slice(0, API_KEY_DEFAULTS.visibleChars),
      prefix: null,
      key: hash,
      referenceId: IMPORTED_KEY_OWNER,
      rateLimitEnabled: false,
      metadata: JSON.stringify({ kind: CALLER_AGENT, imported: from }),
    })
    .onConflictDoNothing({ target: apikeys.key })
    .returning({ id: apikeys.id });
  return inserted.length > 0;
}

/** What making the environment's key agree with `MCP_ROUTER_API_KEY` did. */
export const EnvironmentKeyChange = {
  /** The variable is set and there was no key from it: one was made. */
  Created: 'created',
  /** The variable changed: the old key was removed and one with the new value made. */
  Replaced: 'replaced',
  /** The variable is unset: the key it used to set was removed. */
  Removed: 'removed',
  /** The key already matches the variable, or both are absent. */
  Unchanged: 'unchanged',
} as const;
/** One of the values in {@link EnvironmentKeyChange}. */
export type EnvironmentKeyChange = (typeof EnvironmentKeyChange)[keyof typeof EnvironmentKeyChange];

/** What boot logs for each change, or null for none. */
export const ENVIRONMENT_KEY_NOTICES: Readonly<Record<EnvironmentKeyChange, string | null>> = {
  [EnvironmentKeyChange.Created]:
    'MCP_ROUTER_API_KEY is now an API key that manages servers, workspaces and registries',
  [EnvironmentKeyChange.Replaced]: 'MCP_ROUTER_API_KEY changed: its old value no longer works',
  [EnvironmentKeyChange.Removed]: 'MCP_ROUTER_API_KEY is unset: the key it set was removed',
  [EnvironmentKeyChange.Unchanged]: null,
};

/**
 * Makes the key `MCP_ROUTER_API_KEY` sets agree with the variable: the router's own key, which manages servers,
 * workspaces and registries with no one signed in, the way an orchestrator such as ai-router calls it.
 *
 * @param db - The database.
 * @param token - The variable's value, or undefined when it is unset.
 * @returns What changed. Runs on every boot: the variable is the only place the key is set.
 *
 * @remarks
 * Written straight to the table, hashed the way the plugin hashes, like {@link importToken}. A key with the same value
 * made another way (an imported router token) becomes this one, so one value never names two keys.
 */
export async function syncEnvironmentKey(db: DB, token: string | undefined): Promise<EnvironmentKeyChange> {
  const hash = token === undefined ? null : await defaultKeyHasher(token);
  return db.transaction(async (tx) => {
    const owned = await tx
      .select({ id: apikeys.id, key: apikeys.key, metadata: apikeys.metadata })
      .from(apikeys)
      .where(eq(apikeys.referenceId, IMPORTED_KEY_OWNER));
    const current = owned.filter((row) => isEnvironmentKey(IMPORTED_KEY_OWNER, row.metadata));
    const stale = current.filter((row) => row.key !== hash);
    for (const row of stale) {
      await tx.delete(apikeys).where(eq(apikeys.id, row.id));
    }
    const isAlreadySet = current.length > stale.length;
    if (token === undefined || hash === null) {
      return stale.length > 0 ? EnvironmentKeyChange.Removed : EnvironmentKeyChange.Unchanged;
    }
    if (isAlreadySet) {
      return EnvironmentKeyChange.Unchanged;
    }
    const values = {
      name: IMPORTED_NAMES[ImportedFrom.AdminEnv],
      start: token.slice(0, API_KEY_DEFAULTS.visibleChars),
      prefix: null,
      referenceId: IMPORTED_KEY_OWNER,
      rateLimitEnabled: false,
      expiresAt: null,
      metadata: JSON.stringify({ kind: CALLER_AGENT, imported: ImportedFrom.AdminEnv, scopes: [MANAGE_SCOPE] }),
    };
    await tx
      .insert(apikeys)
      .values({ ...values, key: hash })
      .onConflictDoUpdate({ target: apikeys.key, set: values });
    return stale.length > 0 ? EnvironmentKeyChange.Replaced : EnvironmentKeyChange.Created;
  });
}
