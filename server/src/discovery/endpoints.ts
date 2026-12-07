import { createHash } from 'node:crypto';
import { type AdvertiseOptions, fitInstanceName } from '@cubicecho/mcp-discovery/mdns';
import { ROUTER_NAME, ROUTER_TITLE } from '@mcp-router/shared';
import { isMcpOpen } from '../config/env.ts';
import type { ConfigStore } from '../config/store.ts';

/** The path of the aggregate endpoint; a server's and a workspace's are under it. */
const AGGREGATE_PATH = '/mcp';

/** The header a client sends its API key in (x-api-key works too); only its name is announced. */
const AUTH_HEADER = 'Authorization';

/** What separates the router's own name from a door's in that door's instance name. */
const DOOR_SEPARATOR = ': ';

/** What every instance name a router announces starts with. */
const ROUTER_INSTANCE_PREFIX = `${ROUTER_TITLE} on `;

/** What separates a door's name from the hash that keeps it apart from another door's. */
const TWIN_MARK = ' #';

/** How many hex characters of its own name's hash end a door's name that another door's took. */
const TWIN_HASH_CHARS = 6;

/** A door before it is announced: its name as built, and its path. */
interface Door {
  name: string;
  path: string;
}

/**
 * The doors under the names they are announced under: each fitted to one DNS label, and kept apart when two fit to
 * the same name (`foo.bar` and `foo-bar` both go on the wire as `foo-bar`).
 *
 * @param doors - Each door with its name as built, every name different.
 * @returns The doors in the same order. Of the doors that fit to one name, the one whose name fits as it is keeps
 * it (else the first); each other one is announced as its own name, ` #` and 6 hex characters of that name's hash,
 * fitted.
 */
function withInstanceNames(doors: readonly Door[]): Door[] {
  const fitted = doors.map((door) => ({ ...door, fitted: fitInstanceName(door.name) }));
  const keeperOf = new Map<string, Door>();
  for (const door of fitted) {
    const keeper = keeperOf.get(door.fitted);
    const takesOver = keeper === undefined || (door.name === door.fitted && keeper.name !== door.fitted);
    if (takesOver) {
      keeperOf.set(door.fitted, door);
    }
  }
  return fitted.map((door) => {
    if (keeperOf.get(door.fitted) === door) {
      return { name: door.fitted, path: door.path };
    }
    const hash = createHash('sha256').update(door.name).digest('hex').slice(0, TWIN_HASH_CHARS);
    return { name: fitInstanceName(`${door.name}${TWIN_MARK}${hash}`), path: door.path };
  });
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
 * that followed by `: <server>` or `: w/<slug>`, the door's path under `/mcp`, for the others; each as it goes on
 * the wire (`withInstanceNames`), so the names are also what the router recognises as its own.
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
  const doors = [
    { name: router, path: AGGREGATE_PATH },
    ...doorPaths.map((door) => ({ name: `${router}${DOOR_SEPARATOR}${door}`, path: `${AGGREGATE_PATH}/${door}` })),
  ];
  return withInstanceNames(doors).map(({ name, path }) => ({ name, port, path, requiredHeaders }));
}
