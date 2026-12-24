import { ProtocolEra as Era, type ProtocolEra } from '@cubicecho/mcp-host';
import { ROUTER_NAME } from '@mcp-router/shared';
import type { Request, Response } from 'express';
import { Router } from 'express';
import type { ConfigStore } from '../config/store.ts';
import { errorDetailMessage, httpNotFound, sendError } from '../core/errors.ts';
import { registerAggregate } from './aggregate-proxy.ts';
import { EndpointKind } from './caller-context.ts';
import { PROXY_CAPABILITIES, proxyCapabilities } from './capability.ts';
import { registerDirect } from './direct-proxy.ts';
import { McpEndpoint } from './endpoint.ts';
import {
  type EndpointScope,
  globalScope,
  relayNotifications,
  scopedDeps,
  scopedInstructions,
} from './endpoint-scope.ts';
import type { Handshake } from './handshake.ts';
import type { GatewayManager } from './manager.ts';
import { enabledMembers } from './members.ts';
import { OutputSchemas } from './output-schemas.ts';

/** The header a streamable-HTTP request names its 2025 session in (lower-cased, as Node hands headers over). */
const SESSION_ID_HEADER = 'mcp-session-id';

/**
 * Every `/mcp*` endpoint the router has served, by what it exposes, so shutdown can end their sessions.
 *
 * @remarks
 * An endpoint is built on its first request and kept: its 2025 sessions live in it, and a session outlives config
 * edits — a workspace's follows it through a change of slug, and exposes nothing once it is disabled.
 */
export class McpEndpoints {
  private readonly endpoints = new Map<string, { endpoint: McpEndpoint; unrelay: () => void }>();

  /**
   * Finds an endpoint, building it on first use.
   *
   * @param key - What it exposes: `aggregate`, `w:<workspace id>` or `s:<server id>`.
   * @param build - Builds it, and subscribes it to the downstream notifications it relays.
   * @returns The endpoint.
   */
  get(key: string, build: () => { endpoint: McpEndpoint; unrelay: () => void }): McpEndpoint {
    let entry = this.endpoints.get(key);
    if (!entry) {
      entry = build();
      this.endpoints.set(key, entry);
    }
    return entry.endpoint;
  }

  /**
   * Finds an endpoint already built.
   *
   * @param key - As for {@link get}.
   * @returns The endpoint, or undefined when none was built.
   */
  find(key: string): McpEndpoint | undefined {
    return this.endpoints.get(key)?.endpoint;
  }

  /**
   * Ends every session on every endpoint, at shutdown: a held GET stream never ends on its own, and its client reads a
   * clean end instead of a reset.
   *
   * @returns Resolves once every endpoint has closed.
   */
  async closeAll(): Promise<void> {
    const open = [...this.endpoints.values()];
    this.endpoints.clear();
    for (const { unrelay } of open) {
      unrelay();
    }
    await Promise.all(open.map(({ endpoint }) => endpoint.close()));
  }
}

/** What the /mcp endpoints are built over. */
export interface McpRouterDeps {
  store: ConfigStore;
  manager: GatewayManager;
  /** Where the endpoints are kept. The app owns it, so shutdown can end their sessions. */
  endpoints: McpEndpoints;
}

/**
 * Builds the streamable-HTTP MCP endpoints: `/`, `/w/:slug` and `/:name`.
 *
 * @param deps - The store that says what exists and is enabled, and the manager that reaches it.
 * @returns The router, with paths relative to /mcp.
 *
 * @remarks
 * Each endpoint is an `@cubicecho/mcp-host` handler (see `McpEndpoint`): a 2026-07-28 request is answered by an
 * instance built for it, and a 2025 client's `initialize` mints a session whose instance answers its later
 * POST/GET(SSE)/DELETE requests. A long-lived session is what lets downstream notifications (list_changed,
 * resources/updated, log messages) reach a 2025 client over its GET SSE stream; a 2026-07-28 client hears list
 * changes on `subscriptions/listen`.
 */
export function createMcpRouter(deps: McpRouterDeps): Router {
  const { store, manager, endpoints } = deps;
  const router = Router();
  const settings = () => store.getSettings();
  const onerror = (error: Error) => console.error(`[gateway] MCP endpoint failed: ${errorDetailMessage(error)}`);

  /**
   * Reads what a 1:1 instance re-emits from the downstream's own handshake.
   *
   * @param server - The server: its id keys its instance, its name is for the log.
   * @param era - The era the instance will serve.
   * @returns The handshake; empty, never a rejection, when the server will not connect.
   *
   * @remarks
   * A 2025 instance lives for a session the client asked for exactly this server on, so the spawn is one the session
   * was going to pay anyway. A downstream that will not connect still gets its session: the failure belongs on the
   * first request that needs the server, where it carries its own status and the child's stderr, not on initialize.
   * A 2026-07-28 instance answers one request and is built for every one, so it takes the last handshake as it
   * stands rather than connecting for a `server/discover`; the request that needs the server connects it.
   */
  const handshakeFor = async (server: { id: string; name: string }, era: ProtocolEra): Promise<Handshake> => {
    if (era === Era.Legacy) {
      await manager.getClient(server.id).catch((err: unknown) => {
        console.warn(`[gateway] connecting "${server.name}" for a new session failed: ${errorDetailMessage(err)}`);
      });
    }
    return manager.handshake(server.id);
  };

  /**
   * Builds an aggregate endpoint over everything a scope exposes.
   *
   * @param scope - The servers it merges, and the instance each reaches.
   * @returns The endpoint, relaying its members' notifications under their names.
   */
  const aggregate = (scope: EndpointScope) => () => {
    const deps = scopedDeps(manager, scope, new OutputSchemas());
    const endpoint = new McpEndpoint({
      identify: () => ({
        name: ROUTER_NAME,
        instructions: scopedInstructions(manager, scope),
        capabilities: PROXY_CAPABILITIES,
      }),
      register: (server, session) => registerAggregate(server, deps, session),
      settings,
      // The session is the holder of its subscriptions; when it ends, so do they.
      onSessionClose: (id) => manager.releaseSubscriptions(id),
      onerror,
    });
    const unrelay = relayNotifications(manager, scope, (notification) => endpoint.relay(notification), true);
    return { endpoint, unrelay };
  };

  /**
   * Builds a server's 1:1 endpoint.
   *
   * @param id - The server's id; its name is read as it stands, so a rename is followed.
   * @param fallbackName - Its name when the endpoint was built, for a server since deleted.
   * @returns The endpoint, relaying the server's notifications as they came.
   */
  const direct = (id: string, fallbackName: string) => () => {
    const current = () => {
      const config = store.getServer(id);
      return { id, name: config?.name ?? fallbackName };
    };
    const scope: EndpointScope = {
      servers: () => [{ name: current().name, key: id }],
      origin: () => ({ endpoint: EndpointKind.Server }),
    };
    const deps = scopedDeps(manager, scope, new OutputSchemas());
    const endpoint = new McpEndpoint({
      identify: async (era) => {
        const server = current();
        const downstream = await handshakeFor(server, era);
        return {
          name: `${ROUTER_NAME}/${server.name}`,
          instructions: downstream.instructions,
          capabilities: proxyCapabilities(downstream.capabilities),
        };
      },
      register: (server, session) => registerDirect(server, current().name, deps, session),
      settings,
      onSessionClose: (sessionId) => manager.releaseSubscriptions(sessionId),
      onerror,
    });
    const unrelay = relayNotifications(manager, scope, (notification) => endpoint.relay(notification), false);
    return { endpoint, unrelay };
  };

  /**
   * Tells whether a request names a 2025 session, which an endpoint answers whatever has changed since it started.
   *
   * @param req - The request.
   * @returns True when it carries an `mcp-session-id`.
   */
  const continuesSession = (req: Request): boolean => req.headers[SESSION_ID_HEADER] !== undefined;

  router.all('/', async (req, res) => {
    await endpoints.get('aggregate', aggregate(globalScope(manager))).serve(req, res);
  });

  // A workspace's aggregate over its own instances. Registered before '/:name' so the two segments never reach it.
  router.all('/w/:slug', async (req: Request, res: Response) => {
    const slug = String(req.params.slug);
    const workspace = store.getWorkspaceBySlug(slug);
    const key = workspace ? `w:${workspace.id}` : undefined;
    const existing = key === undefined ? undefined : endpoints.find(key);
    const isAvailable = workspace?.enabled === true || (existing !== undefined && continuesSession(req));
    if (workspace === undefined || key === undefined || isAvailable === false) {
      sendError(
        res,
        httpNotFound(`Unknown or disabled workspace "${slug}": check the slug, and enable it in MCP Router`),
      );
      return;
    }
    // Read on every call, by id: a session outlives config edits, follows its workspace through a change of slug, and
    // exposes nothing once the workspace is deleted or disabled.
    const workspaceId = workspace.id;
    const members = () => {
      const current = store.getWorkspace(workspaceId);
      const isLive = current?.enabled === true;
      return isLive ? enabledMembers(current, store) : [];
    };
    const origin = () => ({
      endpoint: EndpointKind.Workspace,
      workspace: store.getWorkspace(workspaceId)?.slug ?? slug,
    });
    await endpoints.get(key, aggregate({ servers: members, origin })).serve(req, res);
  });

  router.all('/:name', async (req: Request, res: Response) => {
    const name = String(req.params.name);
    const config = store.getServerByName(name);
    const key = config ? `s:${config.id}` : undefined;
    const existing = key === undefined ? undefined : endpoints.find(key);
    // A disabled server's open sessions are still answered, each call saying why it refuses; a new one is not started.
    const isAvailable = config?.enabled === true || (existing !== undefined && continuesSession(req));
    if (config === undefined || key === undefined || isAvailable === false) {
      sendError(res, httpNotFound(`Unknown or disabled server "${name}": check the name, and enable it in MCP Router`));
      return;
    }
    await endpoints.get(key, direct(config.id, config.name)).serve(req, res);
  });

  return router;
}
