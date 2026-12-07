import type { RequestOptions } from '@modelcontextprotocol/client';
import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import type { RequestHandlerExtra } from '@modelcontextprotocol/sdk/shared/protocol.js';
import type { ServerNotification, ServerRequest } from '@modelcontextprotocol/sdk/types.js';
import { McpNotification } from './mcp-method.ts';
import { pushNotification } from './notifications.ts';

/** What a request handler on a proxy server is handed beside the request. */
export type UpstreamExtra = RequestHandlerExtra<ServerRequest, ServerNotification>;

/**
 * Builds the options a proxied `tools/call` is sent downstream with, from the upstream request it answers.
 *
 * @param server - The session's proxy server, which relayed progress is pushed to.
 * @param extra - The upstream request's own extra: its abort signal and its `_meta`.
 * @param timeoutMs - How long the downstream call may take.
 * @returns The signal, the timeout, and a progress relay when the caller asked for progress, as the downstream (SDK v2)
 *   client takes them.
 *
 * @remarks
 * Without these a cancelled call kept running downstream, progress went nowhere, and every call was cut off at 60s.
 * Progress reported against the SDK's own token is re-sent under the caller's on the session's standalone stream,
 * since a JSON-mode transport silently drops a notification tied to a request. No `resetTimeoutOnProgress`: a bound a
 * server can hold open by talking is not one.
 */
export function callOptions(server: Server, extra: UpstreamExtra, timeoutMs: number): RequestOptions {
  const progressToken = extra._meta?.progressToken;
  return {
    signal: extra.signal,
    timeout: timeoutMs,
    ...(progressToken === undefined
      ? {}
      : {
          onprogress: (progress) =>
            pushNotification(server, { method: McpNotification.Progress, params: { ...progress, progressToken } }),
        }),
  };
}
