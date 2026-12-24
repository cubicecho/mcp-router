import { type McpServer, ProtocolError, ProtocolErrorCode } from '@cubicecho/mcp-host';
import { CallVia, ISOLATION_HANDLE } from '@mcp-router/shared';
import type { Client } from '@modelcontextprotocol/client';
import { relayedCall } from './call-options.ts';
import { callerForwarder } from './caller-context.ts';
import { EMPTY_COMPLETION, emptyOnMissing } from './capability.ts';
import { McpMethod } from './mcp-method.ts';
import { listEveryTool } from './paged-lists.ts';
import { isolatedToolCall, withSessionTools } from './session-handles.ts';
import { subscribeHeld, unsubscribeHeld } from './subscriptions.ts';
import { type ProxyDeps, track } from './track.ts';
import { callerOf, type UpstreamCaller, type UpstreamSession } from './upstream.ts';

/**
 * Fills an instance of the MCP server that proxies a single downstream server 1:1 (used for /mcp/:name).
 *
 * @param mcp - The instance, built with the downstream's own instructions and the capabilities `proxyCapabilities`
 * narrows its declared ones to.
 * @param name - The downstream server; every call is made and recorded under it.
 * @param deps - Reaches the server and records its calls.
 * @param [session] - The 2025 session the instance serves; absent for a 2026-07-28 request.
 *
 * @remarks
 * A handler only per surface the instance advertises: the SDK refuses any other, and "no such method" is truer for a
 * tools-only server than an empty resource list.
 */
export function registerDirect(mcp: McpServer, name: string, deps: ProxyDeps, session?: UpstreamSession): void {
  const server = mcp.server;
  const advertised = server.getCapabilities();
  const withClient = <R>(caller: UpstreamCaller, run: (client: Client) => Promise<R>) =>
    deps.withClient(name, run, caller);

  /**
   * Makes a call that names what it acts on: always recorded, under that target.
   *
   * @param method - The MCP method, as recorded.
   * @param target - The tool name, prompt name or resource URI.
   * @param params - The request params, as recorded.
   * @param caller - The upstream request the call answers.
   * @param run - The call against the downstream client.
   * @returns What `run` resolved to.
   * @throws A ProtocolError for any failure, once it is recorded.
   */
  const targetedCall = <R>(
    method: string,
    target: string,
    params: unknown,
    caller: UpstreamCaller,
    run: (client: Client) => Promise<R>,
  ) => track(deps, name, { via: CallVia.Direct, method, target, params }, () => withClient(caller, run));

  /**
   * Makes a routine read, of which only the failures are recorded.
   *
   * @param method - The MCP method, as recorded.
   * @param params - The request params, as recorded.
   * @param caller - The upstream request the read answers.
   * @param empty - Answered in place of a failure when the downstream lacks the capability.
   * @param run - The read against the downstream client.
   * @returns What `run` resolved to, or `empty`.
   */
  const quietRead = <R, E>(
    method: string,
    params: unknown,
    caller: UpstreamCaller,
    empty: E,
    run: (client: Client) => Promise<R>,
  ) =>
    track(
      deps,
      name,
      { via: CallVia.Direct, method, params, failuresOnly: true },
      async () => (await emptyOnMissing(() => withClient(caller, run))) ?? empty,
    );

  if (advertised.tools) {
    server.setRequestHandler('tools/list', async (req, ctx) =>
      track(
        deps,
        name,
        { via: CallVia.Direct, method: McpMethod.ToolsList, params: req.params, failuresOnly: true },
        async () => {
          const caller = callerOf(server, session, ctx);
          const forward = callerForwarder(deps.forwarding, req.params?._meta);
          if (deps.isolation(name) === ISOLATION_HANDLE) {
            // One page with the session tools in it: the handle argument is added to every tool, on any page.
            const all =
              (await emptyOnMissing(() => withClient(caller, (c) => listEveryTool(c, forward.params(name, {}))))) ?? [];
            deps.recordToolCount(name, all.length);
            deps.outputSchemas.record(name, all);
            return { tools: withSessionTools(name, all) };
          }
          // A missing capability means "no tools", so the old count is cleared;
          // any other failure propagates to track().
          const result = await emptyOnMissing(() =>
            withClient(caller, (c) => c.listTools(forward.params(name, req.params), forward.listOptions(name))),
          );
          deps.recordToolCount(name, result?.tools.length ?? 0);
          deps.outputSchemas.record(name, result?.tools ?? []);
          return result ?? { tools: [] };
        },
      ),
    );

    server.setRequestHandler('tools/call', async (req, ctx) => {
      const caller = callerOf(server, session, ctx);
      const forward = callerForwarder(deps.forwarding, req.params?._meta);
      // Readied here, past what the activity log records, so a forwarded header's value is never kept in it.
      const relay = (client: Client, sent: typeof req.params) =>
        relayedCall(client, forward.params(name, sent), caller, ctx, deps.callTimeoutMs(name));
      const recorded = {
        via: CallVia.Direct,
        method: McpMethod.ToolsCall,
        target: req.params.name,
        params: req.params,
      };
      return track(deps, name, recorded, async () => {
        const isIsolated = deps.isolation(name) === ISOLATION_HANDLE;
        const result = isIsolated
          ? await isolatedToolCall(deps, name, req.params, caller, relay)
          : await withClient(caller, (c) => relay(c, req.params));
        // Through the instance's codec: a 2025 client is owed `{ result }` where the listing wrapped the schema.
        return server.projectCallToolResult(result, deps.outputSchemas.of(name, req.params.name));
      });
    });
  }

  if (advertised.resources) {
    server.setRequestHandler('resources/list', async (req, ctx) => {
      const forward = callerForwarder(deps.forwarding, req.params?._meta);
      return quietRead(McpMethod.ResourcesList, req.params, callerOf(server, session, ctx), { resources: [] }, (c) =>
        c.listResources(forward.params(name, req.params), forward.listOptions(name)),
      );
    });

    server.setRequestHandler('resources/templates/list', async (req, ctx) => {
      const forward = callerForwarder(deps.forwarding, req.params?._meta);
      return quietRead(
        McpMethod.ResourceTemplatesList,
        req.params,
        callerOf(server, session, ctx),
        { resourceTemplates: [] },
        (c) => c.listResourceTemplates(forward.params(name, req.params), forward.listOptions(name)),
      );
    });

    server.setRequestHandler('resources/read', async (req, ctx) => {
      const forward = callerForwarder(deps.forwarding, req.params?._meta);
      return targetedCall(McpMethod.ResourcesRead, req.params.uri, req.params, callerOf(server, session, ctx), (c) =>
        c.readResource(forward.params(name, req.params), forward.readOptions(name)),
      );
    });
  }

  // Only where the downstream said it can, and only for a 2025 session, which is what holds a subscription: a
  // subscribe to a server that cannot is a request that exists to fail.
  if (advertised.resources?.subscribe) {
    /**
     * Names the 2025 session a subscription is held under; counted with the aggregate's, since both reach the same
     * downstream connection.
     *
     * @returns The ledger, the server and the session.
     * @throws InvalidRequest without a session: a 2026-07-28 client listens with `subscriptions/listen` instead.
     */
    const held = () => {
      if (!session) {
        throw new ProtocolError(
          ProtocolErrorCode.InvalidRequest,
          'Subscribing to a resource needs a 2025-era session.',
        );
      }
      return { deps, name, session: session.id };
    };
    server.setRequestHandler('resources/subscribe', async (req, ctx) =>
      targetedCall(McpMethod.ResourcesSubscribe, req.params.uri, req.params, callerOf(server, session, ctx), (c) =>
        subscribeHeld(held(), c, req.params),
      ),
    );

    server.setRequestHandler('resources/unsubscribe', async (req, ctx) =>
      targetedCall(McpMethod.ResourcesUnsubscribe, req.params.uri, req.params, callerOf(server, session, ctx), (c) =>
        unsubscribeHeld(held(), c, req.params),
      ),
    );
  }

  if (advertised.prompts) {
    server.setRequestHandler('prompts/list', async (req, ctx) => {
      const forward = callerForwarder(deps.forwarding, req.params?._meta);
      return quietRead(McpMethod.PromptsList, req.params, callerOf(server, session, ctx), { prompts: [] }, (c) =>
        c.listPrompts(forward.params(name, req.params), forward.listOptions(name)),
      );
    });

    server.setRequestHandler('prompts/get', async (req, ctx) => {
      const forward = callerForwarder(deps.forwarding, req.params?._meta);
      return targetedCall(McpMethod.PromptsGet, req.params.name, req.params, callerOf(server, session, ctx), (c) =>
        c.getPrompt(forward.params(name, req.params)),
      );
    });
  }

  if (advertised.completions) {
    // Completions fire per keystroke; like list ops, only their failures are recorded.
    server.setRequestHandler('completion/complete', async (req, ctx) => {
      const forward = callerForwarder(deps.forwarding, req.params?._meta);
      return quietRead(
        McpMethod.CompletionComplete,
        req.params,
        callerOf(server, session, ctx),
        EMPTY_COMPLETION,
        (c) => c.complete(forward.params(name, req.params)),
      );
    });
  }

  if (advertised.logging) {
    server.setRequestHandler('logging/setLevel', async (req, ctx) =>
      track(
        deps,
        name,
        { via: CallVia.Direct, method: McpMethod.LoggingSetLevel, target: req.params.level, params: req.params },
        async () => {
          await emptyOnMissing(() =>
            withClient(callerOf(server, session, ctx), (c) => c.setLoggingLevel(req.params.level)),
          );
          return {};
        },
      ),
    );
  }
}
