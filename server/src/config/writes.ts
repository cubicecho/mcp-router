// The multi-row writes the store and the first-boot import share. Each runs inside the caller's transaction.
import type { ServerConfig, WorkspaceConfig, WorkspaceFile } from '@mcp-router/shared';
import { eq, inArray } from 'drizzle-orm';
import type { Transaction } from '../db/client.ts';
import { servers } from '../db/tables/servers.ts';
import { workspaceMembers } from '../db/tables/workspace-members.ts';
import { workspaces } from '../db/tables/workspaces.ts';
import { memberToRow, serverToRow, workspaceToRow } from './rows.ts';

/**
 * Creates or replaces a server by name. Its id, and so its workspace memberships, survive a replace.
 *
 * @param tx - The transaction.
 * @param config - A validated server config.
 * @returns The server's id.
 */
export async function upsertServer(tx: Transaction, config: ServerConfig): Promise<string> {
  const values = serverToRow(config);
  const [stored] = await tx
    .insert(servers)
    .values(values)
    .onConflictDoUpdate({ target: servers.name, set: { ...values, updatedAt: new Date() } })
    .returning({ id: servers.id });
  if (stored === undefined) {
    throw new Error(`Saving server "${config.name}" returned no row`);
  }
  return stored.id;
}

/**
 * Creates or replaces a workspace by slug, with exactly the members it names.
 *
 * @param tx - The transaction.
 * @param config - A validated workspace config, its members keyed by server id.
 * @returns The workspace's id.
 *
 * @remarks
 * A membership points at a server row, so a member whose server does not exist cannot be stored: it is skipped with a
 * logged warning.
 */
export async function upsertWorkspace(tx: Transaction, config: WorkspaceConfig): Promise<string> {
  const values = workspaceToRow(config);
  const [stored] = await tx
    .insert(workspaces)
    .values(values)
    .onConflictDoUpdate({ target: workspaces.slug, set: { ...values, updatedAt: new Date() } })
    .returning({ id: workspaces.id });
  if (stored === undefined) {
    throw new Error(`Saving workspace "${config.slug}" returned no row`);
  }
  await tx.delete(workspaceMembers).where(eq(workspaceMembers.workspaceId, stored.id));
  const serverIds = Object.keys(config.members);
  const hasNoMembers = serverIds.length === 0;
  if (hasNoMembers) {
    return stored.id;
  }
  const found = await tx.select({ id: servers.id }).from(servers).where(inArray(servers.id, serverIds));
  const existing = new Set(found.map((server) => server.id));
  for (const serverId of serverIds.filter((id) => existing.has(id) === false)) {
    console.warn(
      `[db] workspace "${config.slug}" names server ${serverId}, which does not exist; that member was not stored`,
    );
  }
  const rows = Object.entries(config.members)
    .filter(([serverId]) => existing.has(serverId))
    .map(([serverId, member]) => ({ ...memberToRow(member), workspaceId: stored.id, serverId }));
  const hasRows = rows.length > 0;
  if (hasRows) {
    await tx.insert(workspaceMembers).values(rows);
  }
  return stored.id;
}

/**
 * Imports a workspace from an older router's file, whose members are keyed by server name.
 *
 * @param tx - The transaction, after the servers are stored.
 * @param file - The workspace as its file kept it.
 * @returns The workspace's id.
 *
 * @remarks
 * A member naming no stored server is skipped with a logged warning.
 */
export async function importWorkspace(tx: Transaction, file: WorkspaceFile): Promise<string> {
  const names = Object.keys(file.members);
  const found =
    names.length === 0
      ? []
      : await tx.select({ id: servers.id, name: servers.name }).from(servers).where(inArray(servers.name, names));
  const idByName = new Map(found.map((server) => [server.name, server.id]));
  const members: WorkspaceConfig['members'] = {};
  for (const [name, member] of Object.entries(file.members)) {
    const serverId = idByName.get(name);
    if (serverId === undefined) {
      console.warn(
        `[db] workspace "${file.slug}" names server "${name}", which does not exist; that member was not stored`,
      );
      continue;
    }
    members[serverId] = member;
  }
  return upsertWorkspace(tx, { ...file, members });
}
