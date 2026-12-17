import {
  createMcpHttpHandler,
  createMcpServer,
  type HostRequestContext,
  LegacyServing,
  type McpHostHandler,
  type McpServer,
  type McpServerFactory,
  type ProtocolEra,
  type ServerCapabilities,
} from '@cubicecho/mcp-host';
import type { SettingsFile } from '@mcp-router/shared';
import type { Request, Response } from 'express';
import { GATEWAY_DEFAULTS } from '../core/defaults.ts';
import { SERVER_VERSION } from '../core/version.ts';
import { McpNotification } from './mcp-method.ts';
import { pushNotification } from './notifications.ts';
import type { UpstreamNotification, UpstreamSession } from './upstream.ts';

/** The header a streamable-HTTP request names its 2025 session in (lower-cased, as Node hands headers over). */
const SESSION_ID_HEADER = 'mcp-session-id';
/** The HTTP method a 2025 client opens its session's GET stream with. */
const STREAM_METHOD = 'GET';

/** What the next instance of an endpoint says about itself; re-read for every instance. */
export interface EndpointIdentity {
  /** The server name clients show. */
  name: string;
  /** Orientation for the model. */
  instructions?: string;
  /** What the instance advertises, and so which handlers it gets. */
  capabilities: ServerCapabilities;
}

/** The session settings an endpoint's handlers are built with; edited from the UI while the router runs. */
export type SessionSettings = Pick<SettingsFile, 'sessionIdleTimeoutMs' | 'maxSessions'>;

/** What an endpoint is built over. */
export interface EndpointOptions {
  /**
   * Says what an instance advertises.
   *
   * @param era - The era it will serve: a 2025 instance lives for its session, a 2026-07-28 one for one request.
   */
  identify(era: ProtocolEra): EndpointIdentity | Promise<EndpointIdentity>;
  /**
   * Fills an instance with the proxy's request handlers.
   *
   * @param server - The instance.
   * @param session - The 2025 session it serves; absent for a 2026-07-28 request.
   */
  register(server: McpServer, session: UpstreamSession | undefined): void;
  /** Read whenever a handler is built, so an edited TTL or cap applies to the sessions that start after it. */
  settings(): SessionSettings;
  /**
   * Told after a 2025 session closes, whichever way it ended (DELETE, idle timeout, a dropped transport, shutdown).
   *
   * @param id - The session's id.
   */
  onSessionClose?: (id: string) => void;
  /** Logs what a client only sees as a 500. */
  onerror?: (error: Error) => void;
}

/** One mcp-host handler, the settings it was built with, and the factory for the identity it last built. */
interface Generation {
  handler: McpHostHandler;
  settings: string;
  /** Kept so an unchanged identity is not re-described per instance. */
  built?: { key: string; factory: McpServerFactory };
}

/**
 * Reads the 2025 session id a request carries.
 *
 * @param req - The request.
 * @returns The `mcp-session-id` header (the first, if repeated), or undefined when there is none.
 */
function sessionIdOf(req: Request): string | undefined {
  const raw = req.headers[SESSION_ID_HEADER];
  return Array.isArray(raw) ? raw[0] : raw;
}

/**
 * One `/mcp*` endpoint, served by `@cubicecho/mcp-host` on both protocol eras.
 *
 * @remarks
 * 2026-07-28 requests are served per request; 2025-era clients get sessions (`legacy: 'sessions'`), which mcp-host
 * owns end to end: the transports, the session ids, the GET stream, `Last-Event-ID` replay, the idle timeout and the
 * cap. What is left here is the proxy's: which instance an endpoint builds, and relaying what downstreams announce.
 *
 * A handler's session settings are fixed when it is built, and the router's can be edited while it runs, so an edit
 * starts a new handler (a generation) for the sessions that start after it, while the old one keeps serving the
 * sessions it holds until the last of them closes.
 */
export class McpEndpoint {
  private readonly options: EndpointOptions;
  /** Oldest first; the last one takes every new session and every 2026-07-28 request. */
  private generations: Generation[] = [];

  /**
   * Builds an endpoint; its first handler is built on its first request.
   *
   * @param options - What it serves.
   */
  constructor(options: EndpointOptions) {
    this.options = options;
  }

  /**
   * Serves one HTTP request on either era.
   *
   * @param req - The request, with its JSON body already parsed.
   * @param res - The response.
   */
  async serve(req: Request, res: Response): Promise<void> {
    const generation = this.generationFor(sessionIdOf(req));
    if (req.method === STREAM_METHOD) {
      // A client whose machine slept or dropped off the network never sends a FIN, and a quiet stream never writes to
      // find out — keepalive is what eventually closes it.
      req.socket.setKeepAlive(true, GATEWAY_DEFAULTS.streamKeepAliveMs);
    }
    await generation.handler(req, res);
  }

  /**
   * Serves one web `Request` on either era: the face a test client reaches the endpoint through, with no port.
   *
   * @param request - The request.
   * @returns The response.
   */
  fetch(request: globalThis.Request): Promise<globalThis.Response> {
    const id = request.headers.get(SESSION_ID_HEADER) ?? undefined;
    return this.generationFor(id).handler.fetch(request);
  }

  /**
   * Picks the handler a request goes to.
   *
   * @param id - The 2025 session the request names, if any.
   * @returns The generation holding that session; otherwise the newest, which answers an unknown id 404.
   */
  private generationFor(id: string | undefined): Generation {
    const holder = id === undefined ? undefined : this.generations.find((gen) => gen.handler.sessions.server(id));
    return holder ?? this.current();
  }

  /**
   * Sends a relayed downstream notification to every client of the endpoint that can hear it.
   *
   * @param notification - Already re-targeted for this endpoint (see `namespaceNotification`).
   *
   * @remarks
   * A list change goes through mcp-host's `notify`, which reaches the 2025 sessions and the 2026-07-28
   * `subscriptions/listen` streams alike. A resource update reaches the listen streams the same way and is pushed to
   * each 2025 session itself, since a 2025 client subscribes per session; that push waits for the session's GET stream,
   * so an update sent right after a `resources/subscribe` isn't lost to a client still opening it. Anything else — an
   * unpinned log line — is a 2025 session's alone: a 2026-07-28 client has no stream outside its requests.
   */
  relay(notification: UpstreamNotification): void {
    for (const { handler } of this.generations) {
      switch (notification.method) {
        case McpNotification.ToolsListChanged:
          handler.notify.toolsChanged();
          break;
        case McpNotification.PromptsListChanged:
          handler.notify.promptsChanged();
          break;
        case McpNotification.ResourcesListChanged:
          handler.notify.resourcesChanged();
          break;
        case McpNotification.ResourcesUpdated: {
          const uri = notification.params?.uri;
          if (typeof uri === 'string') {
            handler.notify.resourceUpdated(uri);
          }
          this.pushWhenStreamHeld(handler, notification);
          break;
        }
        default:
          this.pushToSessions(handler, notification);
      }
    }
  }

  /**
   * Ends every session and in-flight request, at shutdown or when the endpoint is dropped.
   *
   * @returns Resolves once every handler has closed.
   */
  async close(): Promise<void> {
    const open = this.generations;
    this.generations = [];
    await Promise.all(open.map(({ handler }) => handler.close()));
  }

  /**
   * Pushes a notification to each 2025 session a handler holds, on its GET stream.
   *
   * @param handler - The handler.
   * @param notification - What to send.
   */
  private pushToSessions(handler: McpHostHandler, notification: UpstreamNotification): void {
    for (const id of handler.sessions.ids()) {
      const instance = handler.sessions.server(id);
      if (instance) {
        pushNotification(instance.server, notification);
      }
    }
  }

  /**
   * Pushes a notification to each 2025 session a handler holds, once that session's client holds its GET stream.
   *
   * @param handler - The handler.
   * @param notification - What to send.
   *
   * @remarks
   * Each session waits on its own, and nothing waits on them: a session that already holds its stream is sent to at
   * once. One that doesn't open it within `GATEWAY_DEFAULTS.streamWaitMs`, or closes first, is sent nothing.
   */
  private pushWhenStreamHeld(handler: McpHostHandler, notification: UpstreamNotification): void {
    for (const id of handler.sessions.ids()) {
      void handler.sessions.waitForStream(id, GATEWAY_DEFAULTS.streamWaitMs).then((isStreamHeld) => {
        const instance = isStreamHeld ? handler.sessions.server(id) : undefined;
        if (instance) {
          pushNotification(instance.server, notification);
        }
      });
    }
  }

  /**
   * The handler new sessions and 2026-07-28 requests go to, building one when the settings moved since the last.
   *
   * @returns The newest generation.
   */
  private current(): Generation {
    const { sessionIdleTimeoutMs, maxSessions } = this.options.settings();
    const settings = `${sessionIdleTimeoutMs}/${maxSessions}`;
    const newest = this.generations.at(-1);
    if (newest?.settings === settings) {
      return newest;
    }
    const handler = createMcpHttpHandler(
      (ctx) => this.instance(ctx, generation),
      { legacy: LegacyServing.Sessions, legacySessions: { idleTimeoutMs: sessionIdleTimeoutMs, maxSessions } },
      this.options.onerror,
    );
    const generation: Generation = { handler, settings };
    handler.sessions.onClose((id) => {
      this.options.onSessionClose?.(id);
      this.retire(generation);
    });
    this.generations.push(generation);
    for (const older of this.generations.slice(0, -1)) {
      this.retire(older);
    }
    return generation;
  }

  /**
   * Closes a superseded generation once it holds no session.
   *
   * @param generation - The generation; the newest is never retired.
   */
  private retire(generation: Generation): void {
    const isNewest = this.generations.at(-1) === generation;
    const isHeld = generation.handler.sessions.ids().length > 0;
    if (isNewest || isHeld) {
      return;
    }
    this.generations = this.generations.filter((gen) => gen !== generation);
    void generation.handler.close();
  }

  /**
   * Builds one instance for mcp-host: once per 2025 session, once per 2026-07-28 request.
   *
   * @param ctx - What mcp-host says about the instance.
   * @param generation - The generation building it, whose handler the instance's session waits on.
   * @returns The filled instance.
   *
   * @remarks
   * The identity is read per instance, because a 1:1 endpoint's is its downstream's own and is learned at a connect.
   * `createMcpServer` fixes it per factory, so a factory is kept for the identity last seen.
   */
  private async instance(
    ctx: Parameters<McpServerFactory>[0],
    generation: Generation,
  ): Promise<Awaited<ReturnType<McpServerFactory>>> {
    const { handler } = generation;
    const identity = await this.options.identify(ctx.era);
    const key = JSON.stringify(identity);
    if (generation.built?.key !== key) {
      const register = (server: McpServer, request: HostRequestContext) => {
        const id = request.session?.id;
        const session =
          id === undefined
            ? undefined
            : { id, waitForStream: (timeoutMs: number) => handler.sessions.waitForStream(id, timeoutMs) };
        this.options.register(server, session);
      };
      generation.built = { key, factory: createMcpServer({ ...identity, version: SERVER_VERSION, register }) };
    }
    return generation.built.factory(ctx);
  }
}
