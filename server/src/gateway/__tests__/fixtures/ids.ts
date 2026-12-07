import { createHash } from 'node:crypto';
import type { ServerConfig, StoredServer, StoredWorkspace, WorkspaceFile } from '@mcp-router/shared';

/**
 * Makes the id a test gives the server or workspace it names, the same on every call.
 *
 * @param name - A server's name or a workspace's slug.
 * @returns A UUID built from the name's hash.
 */
export function testId(name: string): string {
  const hex = createHash('sha256').update(name).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-7${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Gives a server config the id the store would, as {@link testId} makes it from its name.
 *
 * @param config - The config.
 * @returns The config with its id.
 */
export function storedServer(config: ServerConfig): StoredServer {
  return { ...config, id: testId(config.name) };
}

/**
 * Gives a workspace the id the store would, its members keyed by server name the way a test writes them.
 *
 * @param config - The workspace, with `members` keyed by server name.
 * @returns The workspace with its id, its members keyed by {@link testId} of each name.
 */
export function storedWorkspace(config: WorkspaceFile): StoredWorkspace {
  const members = Object.fromEntries(Object.entries(config.members).map(([name, member]) => [testId(name), member]));
  return { ...config, members, id: testId(`workspace:${config.slug}`) };
}
