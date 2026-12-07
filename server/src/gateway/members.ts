import type { StoredServer, StoredWorkspace } from '@mcp-router/shared';
import { type ScopedServer, workspaceInstanceKey } from './instance-key.ts';

/** The slice of ConfigStore these helpers need: is this base server still installed, and what is it called? */
export interface ServerLookup {
  getServer(id: string): StoredServer | undefined;
}

/**
 * Lists a workspace's members whose base server still exists, each as it reaches its own instance in the workspace.
 *
 * @param workspace - The workspace.
 * @param servers - Tells whether a member's base server is still installed, and its name.
 * @param isIncluded - Which members to keep.
 * @returns The members, sorted by name.
 */
function scopedMembers(
  workspace: StoredWorkspace,
  servers: ServerLookup,
  isIncluded: (member: StoredWorkspace['members'][string]) => boolean,
): ScopedServer[] {
  return Object.entries(workspace.members)
    .flatMap(([serverId, member]) => {
      const server = servers.getServer(serverId);
      return server !== undefined && isIncluded(member)
        ? [{ name: server.name, key: workspaceInstanceKey(workspace.id, serverId) }]
        : [];
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Lists the members a workspace aggregate exposes: enabled ones whose base server still exists.
 *
 * @param workspace - The workspace; a member with no `enabled` flag counts as enabled.
 * @param servers - Tells whether a member's base server is still installed.
 * @returns The members by name, each with its instance in the workspace, sorted by name.
 *
 * @remarks
 * Existence is re-checked against the store every time rather than trusted from the config the caller holds, which
 * may have been read before the server was deleted.
 */
export function enabledMembers(workspace: StoredWorkspace, servers: ServerLookup): ScopedServer[] {
  return scopedMembers(workspace, servers, (member) => member.enabled ?? true);
}

/**
 * Lists all members whose base server still exists, enabled or not; used for activity history.
 *
 * @param workspace - The workspace.
 * @param servers - Tells whether a member's base server is still installed.
 * @returns The members by name, each with its instance in the workspace, sorted by name.
 */
export function existingMembers(workspace: StoredWorkspace, servers: ServerLookup): ScopedServer[] {
  return scopedMembers(workspace, servers, () => true);
}
