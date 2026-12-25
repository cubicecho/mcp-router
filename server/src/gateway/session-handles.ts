import {
  type CallToolResult,
  currentNodeRequest,
  ProtocolError,
  ProtocolErrorCode,
  type Tool,
} from '@cubicecho/mcp-host';
import { ISOLATION_DEFAULTS, MS_PER_MINUTE } from '@mcp-router/shared';
import { requestCaller } from '../core/request-caller.ts';
import type { DownstreamClient } from './downstream.ts';
import { HandleError } from './handles.ts';
import type { UpstreamCaller } from './upstream.ts';

/** The router's tool that opens a session handle on a server with `isolation: 'handle'`. */
export const OPEN_SESSION_TOOL = 'open_session';
/** The router's tool that closes one. */
export const CLOSE_SESSION_TOOL = 'close_session';
/** The argument every tool of such a server takes, naming the handle the call runs in. */
export const SESSION_HANDLE_ARG = 'session_handle';

/** What a proxy needs to reach a server's session handles, by server name as the endpoint exposes it. */
export interface HandleDeps {
  /** Opens a handle for `owner` on the named server. */
  openHandle: (name: string, owner: string) => Promise<string>;
  /** Closes one. */
  closeHandle: (name: string, handle: string, owner: string) => Promise<void>;
  /** Runs `run` against a handle's own instance. */
  withHandle: <R>(
    name: string,
    handle: string,
    owner: string,
    run: (client: DownstreamClient) => Promise<R>,
    caller?: UpstreamCaller,
  ) => Promise<R>;
}

/** The handle argument as it is added to every tool's input schema. */
const HANDLE_PROPERTY = {
  type: 'string',
  description: `The session_handle ${OPEN_SESSION_TOOL} returned. Calls with the same handle share state; calls with different handles never do.`,
} as const;

/**
 * Builds the router's two session tools for a server.
 *
 * @returns `open_session` and `close_session`, un-namespaced.
 */
function sessionTools(): Tool[] {
  const idleMinutes = Math.round(ISOLATION_DEFAULTS.handleIdleTimeoutMs / MS_PER_MINUTE);
  return [
    {
      name: OPEN_SESSION_TOOL,
      description:
        `Opens a session of your own on this server and returns its ${SESSION_HANDLE_ARG}. Every other tool here ` +
        `needs one: pass it on each call, and calls with the same handle share state (an open browser, a login). ` +
        `Open one per agent or task. A session closes after ${idleMinutes} minutes without a call, or with ` +
        `${CLOSE_SESSION_TOOL}.`,
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: CLOSE_SESSION_TOOL,
      description: `Closes a session ${OPEN_SESSION_TOOL} opened, and everything it held. Close a session once done.`,
      inputSchema: {
        type: 'object',
        properties: { [SESSION_HANDLE_ARG]: HANDLE_PROPERTY },
        required: [SESSION_HANDLE_ARG],
      },
    },
  ];
}

/**
 * Lists a server's tools as its callers see them when it is isolated by handle.
 *
 * @param serverName - The server, named in the error.
 * @param tools - The downstream's own tools.
 * @returns The two session tools, then every downstream tool with a required `session_handle` argument added.
 * @throws An InternalError ProtocolError when a downstream tool already uses one of the router's names: hiding either
 * one would be a silent surprise, so the listing fails and says which.
 */
export function withSessionTools(serverName: string, tools: Tool[]): Tool[] {
  const clash = tools.find(
    (tool) =>
      tool.name === OPEN_SESSION_TOOL ||
      tool.name === CLOSE_SESSION_TOOL ||
      tool.inputSchema.properties?.[SESSION_HANDLE_ARG] !== undefined,
  );
  if (clash) {
    throw new ProtocolError(
      ProtocolErrorCode.InternalError,
      `Server "${serverName}" can't be isolated by session handle: its tool "${clash.name}" already uses ` +
        `"${OPEN_SESSION_TOOL}", "${CLOSE_SESSION_TOOL}" or "${SESSION_HANDLE_ARG}". Set its isolation to "shared".`,
    );
  }
  const decorated = tools.map((tool) => ({
    ...tool,
    inputSchema: {
      ...tool.inputSchema,
      properties: { ...tool.inputSchema.properties, [SESSION_HANDLE_ARG]: HANDLE_PROPERTY },
      required: [...(tool.inputSchema.required ?? []), SESSION_HANDLE_ARG],
    },
  }));
  return [...sessionTools(), ...decorated];
}

/**
 * Answers a tool call with text, as a model reads it.
 *
 * @param text - What to say.
 * @param [isError] - Whether it is a tool error.
 * @returns The result.
 */
function textResult(text: string, isError = false): CallToolResult {
  return { content: [{ type: 'text', text }], ...(isError ? { isError } : {}) };
}

/**
 * Reads the handle a call names.
 *
 * @param args - The call's arguments.
 * @returns The handle, or undefined when there is none or it is not a string.
 */
function handleArg(args: Record<string, unknown> | undefined): string | undefined {
  const value = args?.[SESSION_HANDLE_ARG];
  return typeof value === 'string' ? value : undefined;
}

/**
 * Runs one `tools/call` on a server isolated by handle: the session tools here, every other tool in its handle's
 * instance, with the handle argument taken off.
 *
 * @param deps - Reaches the server's handles.
 * @param name - The server, as the endpoint exposes it.
 * @param params - The call, under the server's own tool name.
 * @param caller - The upstream request.
 * @param relay - Sends the call downstream on a client.
 * @returns The result. A handle that is missing, unknown, expired or someone else's is a tool error telling the model
 * to open a session, so it can recover by itself, as the spec's guidance on stateful tools asks.
 */
export async function isolatedToolCall(
  deps: HandleDeps,
  name: string,
  params: Parameters<DownstreamClient['callTool']>[0],
  caller: UpstreamCaller,
  relay: (client: DownstreamClient, params: Parameters<DownstreamClient['callTool']>[0]) => Promise<CallToolResult>,
): Promise<CallToolResult> {
  const { owner } = requestCaller(currentNodeRequest());
  const handle = handleArg(params.arguments);
  try {
    if (params.name === OPEN_SESSION_TOOL) {
      const opened = await deps.openHandle(name, owner);
      return { ...textResult(`Opened session ${opened}.`), structuredContent: { [SESSION_HANDLE_ARG]: opened } };
    }
    if (handle === undefined) {
      return textResult(
        `Pass ${SESSION_HANDLE_ARG}: call ${OPEN_SESSION_TOOL} for one, then pass it on every call.`,
        true,
      );
    }
    if (params.name === CLOSE_SESSION_TOOL) {
      await deps.closeHandle(name, handle, owner);
      return textResult(`Closed session ${handle}.`);
    }
    const { [SESSION_HANDLE_ARG]: _handle, ...args } = params.arguments ?? {};
    const forwarded = { ...params, arguments: args };
    return await deps.withHandle(name, handle, owner, (client) => relay(client, forwarded), caller);
  } catch (err) {
    if (err instanceof HandleError) {
      return textResult(err.message, true);
    }
    throw err;
  }
}
