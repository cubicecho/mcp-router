import { errorMessage } from '@cubicecho/server-kit/graphql';
import type { RequestOptions } from '@modelcontextprotocol/client';
import type { DownstreamClient } from './downstream.ts';
import { McpNotification } from './mcp-method.ts';
import type { UpstreamCaller, UpstreamContext } from './upstream.ts';

/**
 * Sends a proxied `tools/call` downstream, relaying its progress to the upstream request, and answers once every
 * relayed notice has been written.
 *
 * @param client - The downstream client.
 * @param params - The call, under the downstream's own tool name.
 * @param caller - The upstream request, which relayed progress is sent to.
 * @param ctx - The upstream request's own context: its abort signal and its `_meta`.
 * @param timeoutMs - How long the downstream call may take.
 * @returns The downstream's result.
 *
 * @remarks
 * Without these a cancelled call kept running downstream, progress went nowhere, and every call was cut off at 60s.
 * Progress reported against the SDK's own token is re-sent under the caller's, tied to the caller's request, so it
 * rides that request's own response stream on either era. No `resetTimeoutOnProgress`: a bound a server can hold open
 * by talking is not one.
 *
 * The result waits for the relay because the result ends that stream: a notice still being written when it went out
 * could be lost.
 */
export async function relayedCall(
  client: DownstreamClient,
  params: Parameters<DownstreamClient['callTool']>[0],
  caller: UpstreamCaller,
  ctx: UpstreamContext,
  timeoutMs: number,
): Promise<Awaited<ReturnType<DownstreamClient['callTool']>>> {
  const progressToken = ctx.mcpReq._meta?.progressToken;
  let relayed = Promise.resolve();
  const options: RequestOptions = { signal: ctx.mcpReq.signal, timeout: timeoutMs };
  if (progressToken !== undefined) {
    options.onprogress = (progress) => {
      const sent = caller.notify({ method: McpNotification.Progress, params: { ...progress, progressToken } });
      relayed = relayed.then(() =>
        sent.catch((err: unknown) => {
          console.warn(`[gateway] failed to relay progress: ${errorMessage(err)}`);
        }),
      );
    };
  }
  const result = await client.callTool(params, options);
  await relayed;
  return result;
}
