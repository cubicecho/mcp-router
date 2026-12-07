import type { Request, Response } from 'express';
import { Router } from 'express';
import type { ConfigStore } from '../config/store.ts';
import { errorDetailMessage, httpNotFound, sendError } from '../core/errors.ts';
import { createAggregateServer } from './aggregate-proxy.ts';
import { createProxyServer } from './direct-proxy.ts';
import {
  type EndpointScope,
  globalScope,
  relayNotifications,
  scopedDeps,
  scopedInstructions,
  serverScope,
} from './endpoint-scope.ts';
import type { Handshake } from './handshake.ts';
import type { GatewayManager } from './manager.ts';
import { enabledMembers } from './members.ts';
import { pushNotification } from './notifications.ts';
import type { SessionRegistry } from './session-registry.ts';

/** What the /mcp endpoints are built over. */
export interface McpRouterDeps {
  store: ConfigStore;
  manager: GatewayManager;
  /** Where the endpoints keep their sessions. The app owns it, so shutdown can end them. */
  sessions: SessionRegistry;
}

/**
 * Builds the streamable-HTTP MCP endpoints, in stateful mode: `/`, `/w/:slug` and `/:name`.
 *
 * @param deps - The store that says what exists and is enabled, and the manager that reaches it.
 * @returns The router, with paths relative to /mcp.
 *
 * @remarks
 * The initialize request mints a session (its own proxy Server + transport), reused across the session's later
 * POST/GET(SSE)/DELETE requests. A long-lived session is what lets downstream notifications (list_changed,
 * resources/updated, log messages) reach the client over its GET SSE stream.
 */
export function createMcpRouter(deps: McpRouterDeps): Router {
  const { store, manager, sessions } = deps;
  const router = Router();

  const everyServer = globalScope(manager);

  /**
   * Reads what a 1:1 session re-emits from the downstream's own handshake, connecting first to get it.
   *
   * @param server - The server to connect: its id keys its instance, its name is for the log.
   * @returns The handshake; empty, never a rejection, when the server will not connect.
   *
   * @remarks
   * The client asked for exactly this server, so the spawn is one the session was going to pay anyway. A downstream
   * that will not connect still gets its session: the failure belongs on the first request that needs the server,
   * where it carries its own status and the child's stderr, not on initialize.
   */
  const connectedHandshake = async (server: { id: string; name: string }): Promise<Handshake> => {
    await manager.getClient(server.id).catch((err: unknown) => {
      console.warn(`[gateway] connecting "${server.name}" for a new session failed: ${errorDetailMessage(err)}`);
    });
    return manager.handshake(server.id);
  };

  /**
   * Start an aggregate session over everything the scope exposes.
   *
   * @param req - The initialize request; anything else is answered 400.
   * @param res - The response the session answers on.
   * @param scope - The servers the session merges, and the instance each reaches.
   */
  const startAggregate = (req: Request, res: Response, scope: EndpointScope): Promise<void> =>
    sessions.start(
      req,
      res,
      () => createAggregateServer(scopedDeps(manager, scope), scopedInstructions(manager, scope)),
      (server) => relayNotifications(manager, scope, server),
    );

  router.all('/', async (req, res) => {
    if (await sessions.resume(req, res)) {
      return;
    }
    await startAggregate(req, res, everyServer);
  });

  // A workspace's aggregate over its own instances. Registered before '/:name' so the two segments never reach it.
  router.all('/w/:slug', async (req, res) => {
    if (await sessions.resume(req, res)) {
      return;
    }
    const slug = req.params.slug;
    const workspace = store.getWorkspaceBySlug(slug);
    const isUnavailable = !workspace || workspace.enabled === false;
    if (isUnavailable) {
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
    await startAggregate(req, res, { servers: members });
  });

  router.all('/:name', async (req, res) => {
    if (await sessions.resume(req, res)) {
      return;
    }
    const name = req.params.name;
    const config = store.getServerByName(name);
    const isUnavailable = !config || config.enabled === false;
    if (isUnavailable) {
      sendError(res, httpNotFound(`Unknown or disabled server "${name}": check the name, and enable it in MCP Router`));
      return;
    }
    await sessions.start(
      req,
      res,
      async () => createProxyServer(name, scopedDeps(manager, serverScope(config)), await connectedHandshake(config)),
      // 1:1 endpoint: no namespacing, forward the owning server's notifications as-is.
      (server) =>
        manager.onNotification((key, notification) => {
          const isOwnServer = key === config.id;
          if (isOwnServer) {
            pushNotification(server, notification);
          }
        }, server),
    );
  });

  return router;
}
