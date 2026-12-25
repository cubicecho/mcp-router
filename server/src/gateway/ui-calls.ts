import { errorMessage } from '@cubicecho/server-kit/graphql';
import {
  CallVia,
  type PromptGetRequest,
  type ResourceReadRequest,
  type StoredWorkspace,
  type ToolCallRequest,
} from '@mcp-router/shared';
import type {
  CallToolRequestParams,
  GetPromptRequestParams,
  ReadResourceRequestParams,
} from '@modelcontextprotocol/client';
import { HttpError, httpBadInput, httpUpstreamFailed } from '../core/errors.ts';
import {
  type CallerForwarder,
  callerForwarder,
  EndpointKind,
  type EndpointOrigin,
  type RequestSource,
} from './caller-context.ts';
import type { DownstreamClient } from './downstream.ts';
import { keyFor, scopeNames } from './endpoint-scope.ts';
import type { InstanceKey } from './instance-key.ts';
import { workspaceEndpointScope } from './listings.ts';
import type { GatewayManager } from './manager.ts';
import { McpMethod } from './mcp-method.ts';
import type { ServerLookup } from './members.ts';
import { NameKind, splitNamespacedName, unknownNamespacedNameMessage } from './naming.ts';
import { recordedCall } from './recorded-call.ts';

// The test calls the UI makes from its try-it panels: call a tool, read a resource, get a prompt, against one server
// or a workspace's aggregate. Each is recorded to the activity log under via 'ui', and names its caller to the server as
// a proxied request does.

/** Where one test call lands: the instance to reach, and the name or URI as that server knows it. */
export interface UiCallTarget {
  /** The instance the call is made against; a workspace member's key records under its own instance. */
  key: InstanceKey;
  /** The name or URI with any `<server>__` prefix removed. */
  target: string;
  /** What a server that is told its caller hears of where the call was made. */
  origin: EndpointOrigin;
}

/**
 * Resolves what a test call asked for into where it lands.
 *
 * @param kind - What is being asked for, for the error message.
 * @param requested - The name or URI exactly as the caller sent it.
 * @returns The instance and the downstream name.
 * @throws BAD_USER_INPUT when it cannot place the request.
 */
export type LocateUiCall = (kind: NameKind, requested: string) => UiCallTarget;

/**
 * Places test calls on one server, under the names it gives them itself.
 *
 * @param serverId - The server's id, which its global instance is keyed by; the caller has checked that it exists.
 * @returns The locator.
 */
export function locateOnServer(serverId: string): LocateUiCall {
  return (_kind, requested) => ({ key: serverId, target: requested, origin: { endpoint: EndpointKind.Ui } });
}

/**
 * Places test calls in a workspace: a `<server>__` prefix picks the member, whose workspace instance is called.
 *
 * @param workspace - The workspace.
 * @param servers - Tells which members' servers still exist.
 * @returns The locator. It refuses a name whose prefix names no enabled member.
 */
export function locateInWorkspace(workspace: StoredWorkspace, servers: ServerLookup): LocateUiCall {
  const scope = workspaceEndpointScope(workspace, servers);
  return (kind, requested) => {
    const names = scopeNames(scope);
    const split = splitNamespacedName(requested, names);
    if (split === undefined) {
      throw httpBadInput(unknownNamespacedNameMessage(kind, requested, names));
    }
    return {
      key: keyFor(scope, split.serverName),
      target: split.name,
      origin: { endpoint: EndpointKind.Ui, workspace: workspace.slug },
    };
  };
}

/** What one test call is recorded as, who made it, and how its failure is worded. */
interface UiCall {
  /** The MCP method, e.g. `tools/call`. */
  method: string;
  /** Where it lands. */
  at: UiCallTarget;
  /** The request, recorded as the call's params. */
  params: unknown;
  /** Who made the call, and the headers it came with. */
  source: RequestSource;
  /** The message of the UPSTREAM_FAILED error raised when the downstream call throws. */
  failLabel: string;
}

/**
 * Starts forwarding one test call's caller to the server it lands on.
 *
 * @param manager - Says whether the instance is told its caller, and with which headers.
 * @param call - The call.
 * @returns The forwarder, which takes the instance's key as the server's name.
 */
function uiCallForwarder(manager: GatewayManager, { at, source }: UiCall): CallerForwarder {
  return callerForwarder(
    (key) => {
      const headers = manager.forwardedHeaders(key);
      return headers === null ? null : { ...at.origin, headers };
    },
    undefined,
    source,
  );
}

/**
 * Runs one downstream test call and records it to the activity log under via 'ui'.
 *
 * @typeParam T - What the call resolves to.
 * @param manager - Reaches the instance and holds its activity log.
 * @param call - What to record, and the label for a failure.
 * @param run - The call to make against the connected client, its params readied by the forwarder.
 * @returns What `run` resolved to.
 * @throws UPSTREAM_FAILED when `run` throws; an HttpError from the manager is rethrown as it is.
 */
async function runUiCall<T>(
  manager: GatewayManager,
  call: UiCall,
  run: (client: DownstreamClient, forward: CallerForwarder) => Promise<T>,
): Promise<T> {
  const { key, target } = call.at;
  const forward = uiCallForwarder(manager, call);
  try {
    return await recordedCall(
      (entry) => manager.recordActivity(key, entry),
      { via: CallVia.Ui, method: call.method, target, params: call.params },
      () => manager.withClient(key, (client) => run(client, forward)),
    );
  } catch (cause) {
    // The manager's own refusal (disabled, backed off, would not connect) already carries its code. It is logged all
    // the same, as it is for a proxied call: "why did my call fail?" is what the Activity view is for.
    if (cause instanceof HttpError) {
      throw cause;
    }
    throw httpUpstreamFailed(call.failLabel, errorMessage(cause), { cause });
  }
}

/**
 * Calls one tool.
 *
 * @param manager - Makes the call and records it.
 * @param locate - Places the call on a server or a workspace member.
 * @param request - The tool's name and arguments.
 * @param source - Who made the call, and the headers it came with.
 * @returns The tool's result as MCP returned it; `isError` marks a tool that reported its own failure.
 */
export function callUiTool(
  manager: GatewayManager,
  locate: LocateUiCall,
  request: ToolCallRequest,
  source: RequestSource,
) {
  const at = locate(NameKind.Tool, request.name);
  return runUiCall(
    manager,
    { method: McpMethod.ToolsCall, at, params: request, source, failLabel: `Tool "${request.name}" failed` },
    (client, forward) =>
      client.callTool(forward.params<CallToolRequestParams>(at.key, { name: at.target, arguments: request.arguments })),
  );
}

/**
 * Reads one resource: a static resource's URI, or one the caller expanded from a template.
 *
 * @param manager - Makes the call and records it.
 * @param locate - Places the call on a server or a workspace member.
 * @param request - The resource's URI.
 * @param source - Who made the call, and the headers it came with.
 * @returns The resource's contents as MCP returned them.
 */
export function readUiResource(
  manager: GatewayManager,
  locate: LocateUiCall,
  request: ResourceReadRequest,
  source: RequestSource,
) {
  const at = locate(NameKind.Resource, request.uri);
  return runUiCall(
    manager,
    {
      method: McpMethod.ResourcesRead,
      at,
      params: request,
      source,
      failLabel: `Resource "${request.uri}" failed to read`,
    },
    (client, forward) =>
      client.readResource(
        forward.params<ReadResourceRequestParams>(at.key, { uri: at.target }),
        forward.readOptions(at.key),
      ),
  );
}

/**
 * Renders one prompt.
 *
 * @param manager - Makes the call and records it.
 * @param locate - Places the call on a server or a workspace member.
 * @param request - The prompt's name and its string arguments.
 * @param source - Who made the call, and the headers it came with.
 * @returns The prompt's messages as MCP returned them.
 */
export function getUiPrompt(
  manager: GatewayManager,
  locate: LocateUiCall,
  request: PromptGetRequest,
  source: RequestSource,
) {
  const at = locate(NameKind.Prompt, request.name);
  return runUiCall(
    manager,
    { method: McpMethod.PromptsGet, at, params: request, source, failLabel: `Prompt "${request.name}" failed` },
    (client, forward) =>
      client.getPrompt(
        forward.params<GetPromptRequestParams>(at.key, { name: at.target, arguments: request.arguments }),
      ),
  );
}
