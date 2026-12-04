import { isSameEndpoint } from '@cubicecho/mcp-discovery';
import {
  createServerFinder,
  type LanServer,
  type ServerFinder,
  type ServerFinderDeps,
} from '@cubicecho/mcp-discovery/mdns';
import { errorMessage } from '@cubicecho/server-kit/graphql';
import {
  type DiscoveredServer,
  DiscoveredServerState,
  type ServerConfig,
  serverNameSchema,
  suggestServerName,
  TRANSPORT_STREAMABLE_HTTP,
} from '@mcp-router/shared';
import { isRouterInstanceName, isRouterServerName } from './endpoints.ts';

/** What the LAN watch needs from the router. */
export interface LanServersDeps
  extends Pick<ServerFinderDeps, 'isWanted' | 'ownInstanceNames' | 'ownPort' | 'log' | 'watch'> {
  /** The server configs, to tell which found servers are already added. */
  servers: () => ServerConfig[];
  /** The discovery keys the user dismissed. */
  dismissed: () => string[];
  /** Called when a server added from the network turns up at a new URL, to point its config there. */
  onMoved: (server: ServerConfig, url: string) => Promise<void>;
}

/** The servers found on the local network, as the router offers them. */
export interface LanServers extends Pick<ServerFinder, 'sync' | 'close'> {
  /** Every found server, with whether it is available, added or dismissed. */
  list: () => DiscoveredServer[];
}

/**
 * A URL without its query, which a user may have added to a server found on the network.
 *
 * @param url - A URL.
 * @returns It without one, or as given when it does not parse.
 */
function withoutQuery(url: string): string {
  const isUnparsable = URL.canParse(url) === false;
  if (isUnparsable) {
    return url;
  }
  const { origin, pathname } = new URL(url);
  return `${origin}${pathname}`;
}

/**
 * The config, if any, linked to a found server by its discovery key.
 *
 * @param key - The found server's discovery key.
 * @param servers - The router's server configs.
 * @returns The config, or undefined when none is. A link saved from a Server Card (`legacyCard`) is never linked by
 * key: its host could serve several cards, so its key may name another of them; it is matched by its URL instead.
 */
function linkedByKey(key: string, servers: ServerConfig[]): ServerConfig | undefined {
  return servers.find(({ discovered }) => discovered?.key === key && discovered.legacyCard !== true);
}

/**
 * The config, if any, that a found server was added as or that already points at its URL.
 *
 * @param found - A found server.
 * @param servers - The router's server configs.
 * @returns The config, or undefined when none matches.
 */
function addedAs(found: LanServer, servers: ServerConfig[]): ServerConfig | undefined {
  const byKey = linkedByKey(found.key, servers);
  if (byKey) {
    return byKey;
  }
  return servers.find(
    ({ transport }) =>
      transport.type === TRANSPORT_STREAMABLE_HTTP && isSameEndpoint(transport.url, found.connection.url),
  );
}

/**
 * A local name for a found server that no config uses yet.
 *
 * @param found - A found server.
 * @param servers - The router's server configs.
 * @returns From the name it gave itself, or its instance name when it gave none: e.g. `skills`, or `skills-2` when
 * `skills` is taken.
 */
function freeName(found: LanServer, servers: ServerConfig[]): string {
  const taken = new Set(servers.map((server) => server.name));
  const base = suggestServerName(found.discovered?.serverInfo.name ?? found.key) || 'server';
  let candidate = base;
  for (let suffix = 2; taken.has(candidate); suffix++) {
    candidate = `${base}-${suffix}`;
  }
  return serverNameSchema.safeParse(candidate).success ? candidate : 'server';
}

/**
 * What has become of a found server.
 *
 * @param config - The config it was added as, if any.
 * @param isDismissed - Whether the user dismissed it.
 * @returns Added wins over dismissed: a server added by hand after a dismissal shows as added.
 */
function stateOf(config: ServerConfig | undefined, isDismissed: boolean): DiscoveredServerState {
  if (config) {
    return DiscoveredServerState.Added;
  }
  return isDismissed ? DiscoveredServerState.Dismissed : DiscoveredServerState.Available;
}

/**
 * Whether a found server is a router's door: it calls itself `mcp-router` or `mcp-router/<server>`, or, when it
 * wants a key before saying, is announced under a router's instance name.
 *
 * @param server - A found server.
 * @returns True for a router's door.
 *
 * @remarks
 * This goes by name alone, so it also hides any other server that calls itself exactly `mcp-router` (or
 * `mcp-router/…`), or is announced under a name starting `MCP Router on `. Such a server can still be added by URL.
 */
function isRouterDoor(server: LanServer): boolean {
  const serverName = server.discovered?.serverInfo.name;
  const saysRouter = serverName !== undefined && isRouterServerName(serverName);
  return saysRouter || isRouterInstanceName(server.key);
}

/**
 * Builds the LAN watch; nothing is watched until the first `sync`.
 *
 * @param deps - The setting, the router's own instance names, its configs, and the network watch.
 * @returns The watch.
 *
 * @remarks
 * Other routers' doors and the router's own (by its instance names, or by this machine announcing on its port) are
 * left out, so two routers never add each other in a loop.
 */
export function createLanServers({ servers, dismissed, onMoved, ...deps }: LanServersDeps): LanServers {
  const followMove = ({ key, connection: { url } }: LanServer): void => {
    const config = linkedByKey(key, servers());
    if (config?.transport.type !== TRANSPORT_STREAMABLE_HTTP) {
      return;
    }
    if (isSameEndpoint(withoutQuery(config.transport.url), withoutQuery(url))) {
      return;
    }
    deps.log(`${config.name} moved to ${url}`);
    onMoved(config, url).catch((error: unknown) => {
      deps.log(`could not point ${config.name} at ${url}: ${errorMessage(error)}`);
    });
  };

  const finder = createServerFinder({
    ...deps,
    isOffered: (server) => isRouterDoor(server) === false,
    onUp: followMove,
  });

  return {
    sync: finder.sync,
    close: finder.close,
    list: () => {
      const known = servers();
      const hidden = new Set(dismissed());
      return finder.servers().map((server): DiscoveredServer => {
        const { key, endpoint, discovered, connection } = server;
        const config = addedAs(server, known);
        const serverInfo = discovered?.serverInfo;
        return {
          key,
          ...(serverInfo ? { name: serverInfo.name, version: serverInfo.version } : {}),
          ...(serverInfo?.title ? { title: serverInfo.title } : {}),
          host: endpoint.host,
          url: connection.url,
          requiredHeaders: connection.requiredHeaders,
          needsCredentials: discovered === null,
          suggestedName: freeName(server, known),
          state: stateOf(config, hidden.has(key)),
          ...(config ? { serverName: config.name } : {}),
        };
      });
    },
  };
}

/**
 * A LAN watch that never watches, for an app built without one (tests, tools).
 *
 * @returns One whose list is always empty.
 */
export function idleLanServers(): LanServers {
  return { sync: async () => undefined, list: () => [], close: async () => undefined };
}

/**
 * Hides a found server from the offer, or offers it again.
 *
 * @param current - The dismissed discovery keys.
 * @param key - The server's discovery key.
 * @param dismissed - True hides it, false offers it again.
 * @returns The new list of dismissed keys, each key once.
 */
export function withDismissed(current: readonly string[], key: string, dismissed: boolean): string[] {
  const others = current.filter((existing) => existing !== key);
  return dismissed ? [...others, key] : others;
}
