import { createHash } from 'node:crypto';
import type { AdvertiseOptions } from '@cubicecho/mcp-discovery/mdns';
import { ROUTER_NAME, ROUTER_TITLE } from '@mcp-router/shared';
import { isMcpOpen } from '../config/env.ts';
import type { ConfigStore } from '../config/store.ts';

/** The path of the aggregate endpoint; a server's and a workspace's are under it. */
const AGGREGATE_PATH = '/mcp';

/** The header a client sends its API key in (x-api-key works too); only its name is announced. */
const AUTH_HEADER = 'Authorization';

/** The longest DNS-SD instance name, in bytes: one DNS label. */
const INSTANCE_NAME_MAX_BYTES = 63;

/** How many hex characters of a hash end an instance name that had to be cut, so two cut names stay apart. */
const CUT_NAME_HASH_CHARS = 6;

/** What separates the router's own name from a door's in that door's instance name. */
const DOOR_SEPARATOR = ': ';

/** What every instance name a router announces starts with. */
const ROUTER_INSTANCE_PREFIX = `${ROUTER_TITLE} on `;

/**
 * An instance name cut to what one DNS label holds, with a short hash of the whole name at the end when it had to
 * be cut.
 *
 * @param name - The name as built; ASCII, as server names, slugs and the instance id are.
 * @returns At most 63 bytes.
 */
function fitInstanceName(name: string): string {
  const fits = Buffer.byteLength(name) <= INSTANCE_NAME_MAX_BYTES;
  if (fits) {
    return name;
  }
  const hash = createHash('sha256').update(name).digest('hex').slice(0, CUT_NAME_HASH_CHARS);
  return `${name.slice(0, INSTANCE_NAME_MAX_BYTES - CUT_NAME_HASH_CHARS - 1)}~${hash}`;
}

/**
 * Whether an mDNS instance name is one a router announces a door under: `MCP Router on <instance>`, alone for the
 * aggregate or followed by `: <door>`.
 *
 * @param name - An instance name found on the network.
 * @returns True for a router's door.
 */
export function isRouterInstanceName(name: string): boolean {
  return name.startsWith(ROUTER_INSTANCE_PREFIX);
}

/**
 * Whether the name a server gives itself is a router's: `mcp-router` for the aggregate and a workspace,
 * `mcp-router/<server>` for a proxied server.
 *
 * @param serverName - `serverInfo.name` from what the server said it is.
 * @returns True for a router's door.
 */
export function isRouterServerName(serverName: string): boolean {
  return serverName === ROUTER_NAME || serverName.startsWith(`${ROUTER_NAME}/`);
}

/**
 * The MCP doors the router announces on the network, one mDNS instance each: the aggregate, every enabled server and
 * every enabled workspace.
 *
 * @param store - Where the servers, workspaces and settings are read from; read on every call.
 * @param port - The port the router listens on.
 * @returns What to announce for each door. Its instance name is `MCP Router on <instance>` for the aggregate, and
 * that followed by `: <server>` or `: w/<slug>`, the door's path under `/mcp`, for the others.
 *
 * @remarks
 * Every door asks for an API key, unless the `openMcp` setting has opened them. What a door is (its name, version
 * and capabilities) it says itself, through MCP.
 */
export function routerDoors(store: ConfigStore, port: number): AdvertiseOptions[] {
  const settings = store.getSettings();
  const router = `${ROUTER_INSTANCE_PREFIX}${settings.instanceId ?? 'router'}`;
  const requiredHeaders = isMcpOpen(settings) ? [] : [AUTH_HEADER];
  const doorPaths = [
    ...store
      .getServers()
      .filter((server) => server.enabled)
      .map((server) => server.name),
    ...store
      .getWorkspaces()
      .filter((workspace) => workspace.enabled)
      .map((workspace) => `w/${workspace.slug}`),
  ];
  const aggregate = { name: fitInstanceName(router), port, path: AGGREGATE_PATH, requiredHeaders };
  const doors = doorPaths.map((door) => ({
    name: fitInstanceName(`${router}${DOOR_SEPARATOR}${door}`),
    port,
    path: `${AGGREGATE_PATH}/${door}`,
    requiredHeaders,
  }));
  return [aggregate, ...doors];
}
