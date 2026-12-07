/**
 * Identifies one managed instance: a server's global one is keyed by the server's id, a workspace member's by
 * {@link workspaceInstanceKey}.
 */
export type InstanceKey = string;

/** A server as an endpoint exposes it: by the name its tools are namespaced under, reaching one instance. */
export interface ScopedServer {
  /** The server's name, which prefixes its tools, prompts and resources. */
  name: string;
  /** The instance this endpoint reaches it through. */
  key: InstanceKey;
}

/**
 * Builds the key of a server's instance inside a workspace.
 *
 * @param workspaceId - The workspace's id.
 * @param serverId - The member's server id.
 * @returns `w:<workspaceId>:<serverId>`; the ':' means it never collides with a server's id.
 */
export function workspaceInstanceKey(workspaceId: string, serverId: string): InstanceKey {
  return `w:${workspaceId}:${serverId}`;
}

/**
 * Tells whether a key is a server's own, the one its global instance runs under.
 *
 * @param key - Any instance key.
 * @returns True when it is not a workspace member's key, which alone contains ':'.
 */
export function isBaseServerKey(key: InstanceKey): boolean {
  return key.includes(':') === false;
}
