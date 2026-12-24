import { type McpServer, ProtocolError, ProtocolErrorCode } from '@cubicecho/mcp-host';
import { CallVia, ISOLATION_HANDLE } from '@mcp-router/shared';
import type { Client } from '@modelcontextprotocol/client';
import { relayedCall } from './call-options.ts';
import { callerForwarder } from './caller-context.ts';
import { EMPTY_COMPLETION, emptyOnMissing } from './capability.ts';
import { collectFrom } from './fan-out.ts';
import { McpMethod } from './mcp-method.ts';
import {
  NameKind,
  namespacePrompt,
  namespaceResource,
  namespaceResourceTemplate,
  namespaceTool,
  splitNamespacedName,
  unknownNamespacedNameMessage,
} from './naming.ts';
import { listEveryPrompt, listEveryResource, listEveryResourceTemplate, listEveryTool } from './paged-lists.ts';
import { isolatedToolCall, withSessionTools } from './session-handles.ts';
import { subscribeHeld, unsubscribeHeld } from './subscriptions.ts';
import { namespaceResultLinks } from './tool-result.ts';
import { type ProxyDeps, track } from './track.ts';
import { callerOf, type UpstreamCaller, type UpstreamSession } from './upstream.ts';

/** The type of a completion ref that points at a prompt; the other kind points at a resource. */
const PROMPT_REF = 'ref/prompt' as const;

/** What an aggregate proxy needs: the proxy deps, plus which servers it merges. */
export interface AggregateDeps extends ProxyDeps {
  /** Names of all enabled servers at request time. */
  serverNames: () => string[];
}

/**
 * Fills an instance of the MCP server that merges several downstream servers (used for /mcp and /mcp/w/:slug).
 *
 * @param mcp - The instance, built with {@link PROXY_CAPABILITIES} and the merged member instructions (see
 * `mergeInstructions`): an aggregate never connects its members while a client is initializing, so what any of them
 * might support is the honest answer.
 * @param deps - Reaches each member by name and says which names are exposed, re-read on every request.
 * @param [session] - The 2025 session the instance serves; absent for a 2026-07-28 request.
 *
 * @remarks
 * Tool/prompt names and resource URIs are prefixed `<server>__`, the resource links in a tool result included; calls
 * strip the prefix and route to the owning client. In a listing, a member that fails to connect or lacks the
 * capability is skipped, not fatal.
 */
export function registerAggregate(mcp: McpServer, deps: AggregateDeps, session?: UpstreamSession): void {
  const server = mcp.server;

  // List ops fan out to every exposed server; collectFrom says what is recorded.
  const collect = <T>(
    method: string,
    caller: UpstreamCaller,
    fn: (client: Client, name: string) => Promise<T[]>,
  ): Promise<T[]> => collectFrom(deps.serverNames(), method, { ...deps, caller }, fn);

  const route = (full: string, kind: NameKind) => {
    const names = deps.serverNames();
    const split = splitNamespacedName(full, names);
    if (!split) {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, unknownNamespacedNameMessage(kind, full, names));
    }
    return split;
  };

  /**
   * Route a namespaced name to its owning server and run the call there with the prefix stripped.
   *
   * @param method - The MCP method, as recorded.
   * @param kind - What is being named, for the error message.
   * @param full - The namespaced name or URI as the client sent it.
   * @param strip - Rebuilds the request params around the un-prefixed name.
   * @param caller - The upstream request the call answers.
   * @param run - The call, given the owning client, the rebuilt params and the owning server's name.
   * @returns What `run` resolved to.
   * @throws An InvalidParams ProtocolError, unrecorded, when no exposed server owns the name.
   *
   * @remarks
   * Routing runs before track(): a name that resolves to no known server has no server to attribute it to. Once
   * resolved, every outcome, downstream failures included, is recorded under that server.
   */
  const routedCall = <P, R>(
    method: string,
    kind: NameKind,
    full: string,
    strip: (name: string) => P,
    caller: UpstreamCaller,
    run: (client: Client, params: P, serverName: string) => Promise<R>,
  ): Promise<R> => {
    const { serverName, name } = route(full, kind);
    const params = strip(name);
    return track(deps, serverName, { via: CallVia.Aggregate, method, target: name, params }, () =>
      deps.withClient(serverName, (client) => run(client, params, serverName), caller),
    );
  };

  /**
   * Names the 2025 session a subscription is held under.
   *
   * @returns The session's id.
   * @throws InvalidRequest without one: `resources/subscribe` is a 2025-era method, and a 2026-07-28 client listens
   * with `subscriptions/listen` instead.
   */
  const holder = (): string => {
    if (!session) {
      throw new ProtocolError(ProtocolErrorCode.InvalidRequest, 'Subscribing to a resource needs a 2025-era session.');
    }
    return session.id;
  };

  server.setRequestHandler('tools/list', async (req, ctx) => {
    const forward = callerForwarder(deps.forwarding, req.params?._meta);
    const tools = await collect(McpMethod.ToolsList, callerOf(server, session, ctx), async (client, name) => {
      // A missing capability is "no tools", so any old count is cleared; collect() skips any other failure.
      const all = await emptyOnMissing(() => listEveryTool(client, forward.params(name, {})));
      deps.recordToolCount(name, all?.length ?? 0);
      deps.outputSchemas.record(name, all ?? []);
      const listed = deps.isolation(name) === ISOLATION_HANDLE ? withSessionTools(name, all ?? []) : (all ?? []);
      return listed.map((tool) => namespaceTool(name, tool));
    });
    return { tools };
  });

  server.setRequestHandler('tools/call', async (req, ctx) => {
    const caller = callerOf(server, session, ctx);
    const { serverName, name } = route(req.params.name, NameKind.Tool);
    const params = { ...req.params, name };
    const forward = callerForwarder(deps.forwarding, req.params?._meta);
    // Readied here, past what the activity log records, so a forwarded header's value is never kept in it.
    const relay = (client: Client, sent: typeof params) =>
      relayedCall(client, forward.params(serverName, sent), caller, ctx, deps.callTimeoutMs(serverName));
    return track(
      deps,
      serverName,
      { via: CallVia.Aggregate, method: McpMethod.ToolsCall, target: name, params },
      async () => {
        const isIsolated = deps.isolation(serverName) === ISOLATION_HANDLE;
        const result = isIsolated
          ? await isolatedToolCall(deps, serverName, params, caller, relay)
          : await deps.withClient(serverName, (client) => relay(client, params), caller);
        // Through the instance's codec: a 2025 client is owed `{ result }` where the listing wrapped the schema.
        return server.projectCallToolResult(
          namespaceResultLinks(serverName, result),
          deps.outputSchemas.of(serverName, params.name),
        );
      },
    );
  });

  server.setRequestHandler('resources/list', async (req, ctx) => {
    const forward = callerForwarder(deps.forwarding, req.params?._meta);
    const resources = await collect(McpMethod.ResourcesList, callerOf(server, session, ctx), async (client, name) => {
      const all = await listEveryResource(client, forward.params(name, {}));
      return all.map((resource) => namespaceResource(name, resource));
    });
    return { resources };
  });

  server.setRequestHandler('resources/templates/list', async (req, ctx) => {
    const caller = callerOf(server, session, ctx);
    const forward = callerForwarder(deps.forwarding, req.params?._meta);
    const resourceTemplates = await collect(McpMethod.ResourceTemplatesList, caller, async (client, name) => {
      const all = await listEveryResourceTemplate(client, forward.params(name, {}));
      return all.map((template) => namespaceResourceTemplate(name, template));
    });
    return { resourceTemplates };
  });

  server.setRequestHandler('resources/read', async (req, ctx) => {
    const forward = callerForwarder(deps.forwarding, req.params?._meta);
    return routedCall(
      McpMethod.ResourcesRead,
      NameKind.Resource,
      req.params.uri,
      (uri) => ({ ...req.params, uri }),
      callerOf(server, session, ctx),
      (client, params, serverName) =>
        client.readResource(forward.params(serverName, params), forward.readOptions(serverName)),
    );
  });

  server.setRequestHandler('prompts/list', async (req, ctx) => {
    const forward = callerForwarder(deps.forwarding, req.params?._meta);
    const prompts = await collect(McpMethod.PromptsList, callerOf(server, session, ctx), async (client, name) => {
      const all = await listEveryPrompt(client, forward.params(name, {}));
      return all.map((prompt) => namespacePrompt(name, prompt));
    });
    return { prompts };
  });

  server.setRequestHandler('prompts/get', async (req, ctx) => {
    const forward = callerForwarder(deps.forwarding, req.params?._meta);
    return routedCall(
      McpMethod.PromptsGet,
      NameKind.Prompt,
      req.params.name,
      (name) => ({ ...req.params, name }),
      callerOf(server, session, ctx),
      (client, params, serverName) => client.getPrompt(forward.params(serverName, params)),
    );
  });

  // The ref is namespaced like the prompt or resource it points at: strip it to route, and send it on un-prefixed.
  server.setRequestHandler('completion/complete', async (req, ctx) => {
    const caller = callerOf(server, session, ctx);
    const ref = req.params.ref;
    const isPromptRef = ref.type === PROMPT_REF;
    const full = isPromptRef ? ref.name : ref.uri;
    const { serverName, name } = route(full, NameKind.CompletionRef);
    const strippedRef = isPromptRef ? { ...ref, name } : { ...ref, uri: name };
    const params = { ...req.params, ref: strippedRef };
    const forward = callerForwarder(deps.forwarding, req.params?._meta);
    return track(
      deps,
      serverName,
      { via: CallVia.Aggregate, method: McpMethod.CompletionComplete, target: full, params, failuresOnly: true },
      async () => {
        return (
          (await emptyOnMissing(() =>
            deps.withClient(serverName, (client) => client.complete(forward.params(serverName, params)), caller),
          )) ?? EMPTY_COMPLETION
        );
      },
    );
  });

  server.setRequestHandler('resources/subscribe', async (req, ctx) =>
    routedCall(
      McpMethod.ResourcesSubscribe,
      NameKind.Resource,
      req.params.uri,
      (uri) => ({ ...req.params, uri }),
      callerOf(server, session, ctx),
      (client, params, serverName) => subscribeHeld({ deps, name: serverName, session: holder() }, client, params),
    ),
  );

  server.setRequestHandler('resources/unsubscribe', async (req, ctx) =>
    routedCall(
      McpMethod.ResourcesUnsubscribe,
      NameKind.Resource,
      req.params.uri,
      (uri) => ({ ...req.params, uri }),
      callerOf(server, session, ctx),
      // Answered here while another session still holds the URI: the downstream
      // connection is shared, and its subscription is theirs too.
      (client, params, serverName) => unsubscribeHeld({ deps, name: serverName, session: holder() }, client, params),
    ),
  );

  // setLevel has no ref, so it applies to the whole connection: fan the level
  // out to every member (best-effort — capability-less members are skipped).
  server.setRequestHandler('logging/setLevel', async (req, ctx) => {
    await collect(McpMethod.LoggingSetLevel, callerOf(server, session, ctx), async (client) => {
      await client.setLoggingLevel(req.params.level);
      return [];
    });
    return {};
  });
}
