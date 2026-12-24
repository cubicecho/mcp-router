// Maps the config shapes `@mcp-router/shared` describes to table rows and back. Reads are validated with the same
// zod schemas the files used, so a row written by hand or by a later GraphQL mutation is checked like a file was.
import {
  type DiscoveredFrom,
  type Registry,
  registrySchema,
  type ServerConfig,
  type SettingsFile,
  type StoredServer,
  type StoredWorkspace,
  settingsFileSchema,
  storedServerSchema,
  storedWorkspaceSchema,
  type WorkspaceConfig,
  type WorkspaceMember,
} from '@mcp-router/shared';
import type { RegistryRow, registries } from '../db/tables/registries.ts';
import type { ServerRow, servers } from '../db/tables/servers.ts';
import type { SettingsRow, settings } from '../db/tables/settings.ts';
import type { WorkspaceMemberRow, workspaceMembers } from '../db/tables/workspace-members.ts';
import type { WorkspaceRow, workspaces } from '../db/tables/workspaces.ts';

/** The columns a settings write sets: every one but the id and the timestamps. */
export type SettingsValues = Omit<typeof settings.$inferInsert, 'id' | 'createdAt' | 'updatedAt'>;
/** The columns a registry write sets. */
export type RegistryValues = Omit<typeof registries.$inferInsert, 'id' | 'createdAt' | 'updatedAt'>;
/** The columns a server write sets. */
export type ServerValues = Omit<typeof servers.$inferInsert, 'id' | 'createdAt' | 'updatedAt'>;
/** The columns a workspace write sets. */
export type WorkspaceValues = Omit<typeof workspaces.$inferInsert, 'id' | 'createdAt' | 'updatedAt'>;
/** The columns a membership write sets, apart from which workspace and server it joins. */
export type MemberValues = Omit<
  typeof workspaceMembers.$inferInsert,
  'id' | 'workspaceId' | 'serverId' | 'createdAt' | 'updatedAt'
>;

/**
 * Drops the null columns, which the schemas spell as an absent key.
 *
 * @param row - The columns to keep.
 * @returns A copy without the null values.
 */
function withoutNulls(row: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null));
}

/**
 * Reads the settings row.
 *
 * @param row - The settings row.
 * @returns The settings.
 * @throws When the row fails `settingsFileSchema`.
 */
export function settingsFromRow(row: SettingsRow): SettingsFile {
  const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...columns } = row;
  return settingsFileSchema.parse(withoutNulls(columns));
}

/**
 * Writes settings as the settings row's columns.
 *
 * @param value - Validated settings.
 * @returns The columns, null for each absent optional key.
 */
export function settingsToRow(value: SettingsFile): SettingsValues {
  return {
    port: value.port,
    authToken: value.authToken,
    authEnabled: value.authEnabled,
    host: value.host ?? null,
    allowedOrigins: value.allowedOrigins,
    idleTimeoutMs: value.idleTimeoutMs,
    sessionIdleTimeoutMs: value.sessionIdleTimeoutMs,
    maxSessions: value.maxSessions,
    connectTimeoutMs: value.connectTimeoutMs,
    callTimeoutMs: value.callTimeoutMs,
    instanceId: value.instanceId ?? null,
    openMcp: value.openMcp,
    lanAdvertise: value.lanAdvertise,
    lanDiscovery: value.lanDiscovery,
    lanDismissed: value.lanDismissed,
  };
}

/**
 * Reads a registry row.
 *
 * @param row - The registry row.
 * @returns The registry.
 * @throws When the row fails `registrySchema`.
 */
export function registryFromRow(row: RegistryRow): Registry {
  return registrySchema.parse({ name: row.name, url: row.url });
}

/**
 * Writes a registry as a row's columns.
 *
 * @param value - A validated registry.
 * @returns The columns.
 */
export function registryToRow(value: Registry): RegistryValues {
  return { name: value.name, url: value.url };
}

/**
 * Where a server was found on the network, keyed as discovery keys it now.
 *
 * @param discovered - As stored.
 * @returns As stored, except a link saved when discovery read Server Cards, keyed `<instance>/<card name>` with the
 * card's name in `cardName`: that one is keyed by its instance alone, and marked `legacyCard`, since one host could
 * serve several cards and the instance's key may now name another of them. It is stored that way the next time the
 * server is saved.
 */
export function currentDiscoveredFrom(discovered: DiscoveredFrom): DiscoveredFrom {
  const { key, cardName, ...rest } = discovered;
  const cardSuffix = typeof cardName === 'string' ? `/${cardName}` : null;
  const isCardKey = cardSuffix !== null && key.length > cardSuffix.length && key.endsWith(cardSuffix);
  if (isCardKey) {
    return { ...rest, key: key.slice(0, -cardSuffix.length), legacyCard: true };
  }
  return discovered;
}

/**
 * Reads a server row.
 *
 * @param row - The server row.
 * @returns The server's config, with its id.
 * @throws When the row fails `storedServerSchema`.
 */
export function serverFromRow(row: ServerRow): StoredServer {
  const { createdAt: _createdAt, updatedAt: _updatedAt, ...columns } = row;
  const server = storedServerSchema.parse(withoutNulls(columns));
  return server.discovered ? { ...server, discovered: currentDiscoveredFrom(server.discovered) } : server;
}

/**
 * Writes a server's config as a row's columns.
 *
 * @param value - A validated server config.
 * @returns The columns, null for each absent optional key.
 */
export function serverToRow(value: ServerConfig): ServerValues {
  return {
    name: value.name,
    displayName: value.displayName ?? null,
    description: value.description ?? null,
    enabled: value.enabled,
    source: value.source,
    transport: value.transport,
    env: value.env,
    envMeta: value.envMeta,
    idleTimeoutMs: value.idleTimeoutMs ?? null,
    callTimeoutMs: value.callTimeoutMs ?? null,
    isolation: value.isolation,
    forwardCaller: value.forwardCaller,
    forwardHeaders: value.forwardHeaders,
    oauth: value.oauth ?? null,
    discovered: value.discovered ?? null,
  };
}

/**
 * Reads a workspace row and its memberships.
 *
 * @param row - The workspace row.
 * @param members - Its memberships.
 * @returns The workspace's config with its id, members keyed by server id.
 * @throws When it fails `storedWorkspaceSchema`.
 */
export function workspaceFromRows(row: WorkspaceRow, members: WorkspaceMemberRow[]): StoredWorkspace {
  const entries = members.map((member) => {
    const { id: _id, workspaceId: _w, serverId, createdAt: _c, updatedAt: _u, ...columns } = member;
    return [serverId, withoutNulls(columns)] as const;
  });
  return storedWorkspaceSchema.parse({
    id: row.id,
    name: row.name,
    slug: row.slug,
    enabled: row.enabled,
    ...(row.description === null ? {} : { description: row.description }),
    members: Object.fromEntries(entries),
  });
}

/**
 * Writes a workspace's own fields as a row's columns. Its members are rows of their own.
 *
 * @param value - A validated workspace config.
 * @returns The columns.
 */
export function workspaceToRow(value: WorkspaceConfig): WorkspaceValues {
  return { name: value.name, slug: value.slug, enabled: value.enabled, description: value.description ?? null };
}

/**
 * Writes one member's overrides as a membership row's columns.
 *
 * @param value - A validated member.
 * @returns The columns, null for each override left out.
 */
export function memberToRow(value: WorkspaceMember): MemberValues {
  return {
    enabled: value.enabled,
    env: value.env ?? null,
    args: value.args ?? null,
    headers: value.headers ?? null,
    url: value.url ?? null,
    forwardCaller: value.forwardCaller ?? null,
    forwardHeaders: value.forwardHeaders ?? null,
  };
}
