import type { McpServer, ServerContext } from '@cubicecho/mcp-host';

/** The low-level server an endpoint's instance answers on: what the proxy's request handlers are set on. */
export type UpstreamServer = McpServer['server'];

/** A notification as the upstream server sends it. */
export type UpstreamNotification = Parameters<UpstreamServer['notification']>[0];

/** What a request handler on an upstream server is handed beside the request. */
export type UpstreamContext = ServerContext;

/**
 * The 2025-era session an instance serves.
 *
 * @remarks
 * Absent on a 2026-07-28 request, which carries everything itself and has no session: no stream outlives it, and the
 * server cannot put a question back to its client mid-call.
 */
export interface UpstreamSession {
  /** The session id, as mcp-host minted it. Also what the session's resource subscriptions are held under. */
  readonly id: string;
  /**
   * Waits for the client to hold its GET stream, where a message that answers no request goes.
   *
   * @param timeoutMs - How long to wait.
   * @returns True once the stream is held, false when the wait ran out.
   */
  waitForStream(timeoutMs: number): Promise<boolean>;
}

/**
 * The upstream request a downstream call is made for.
 *
 * @remarks
 * Handed down with every call, so a downstream message that can be pinned on the one request in flight (a log line, a
 * question, progress) reaches that request's client and no other (see `InFlightLedger`).
 */
export interface UpstreamCaller {
  /** The instance answering the request; for a 2025 session, the session's own for its whole life. */
  readonly server: UpstreamServer;
  /** The 2025 session the request arrived on; absent on a 2026-07-28 request. */
  readonly session?: UpstreamSession;
  /**
   * Sends a notification tied to the request, on its own response stream.
   *
   * @param notification - What to send.
   * @returns Resolves once it is handed to the transport.
   */
  notify(notification: UpstreamNotification): Promise<void>;
}

/**
 * Names the upstream request a handler is answering.
 *
 * @param server - The instance the handler was set on.
 * @param session - The 2025 session the instance serves, if any.
 * @param ctx - The handler's context.
 * @returns The caller, to hand down with the request's downstream calls.
 */
export function callerOf(
  server: UpstreamServer,
  session: UpstreamSession | undefined,
  ctx: UpstreamContext,
): UpstreamCaller {
  return { server, session, notify: (notification) => ctx.mcpReq.notify(notification) };
}
