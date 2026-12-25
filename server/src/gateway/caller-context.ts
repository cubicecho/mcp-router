import { currentNodeRequest, type NodeRequest } from '@cubicecho/mcp-host';
import type { CacheableRequestOptions } from '@modelcontextprotocol/client';
import { requestCaller } from '../core/request-caller.ts';
import { type TraceContext, traceOf, withTrace } from './trace-context.ts';

/**
 * The `_meta` key a server is told its caller under. Only the router writes it: one a client sends is removed from
 * every proxied request.
 */
export const CALLER_META_KEY = 'io.github.cubicecho.mcp-router/caller';

/** The kinds of endpoint a request comes in by, as a server is told them. */
export const EndpointKind = {
  /** `/mcp`, every enabled server merged. */
  Aggregate: 'aggregate',
  /** `/mcp/<name>`, one server. */
  Server: 'server',
  /** `/mcp/w/<slug>`, a workspace's members merged. */
  Workspace: 'workspace',
} as const;
/** One of the {@link EndpointKind} values. */
export type EndpointKind = (typeof EndpointKind)[keyof typeof EndpointKind];

/** Which endpoint a request came in by. */
export interface EndpointOrigin {
  endpoint: EndpointKind;
  /** The workspace's slug, for a workspace's endpoint. */
  workspace?: string;
}

/** What a server that is told its caller is sent. */
export interface CallerForwarding extends EndpointOrigin {
  /** The client request headers to pass on, by lower-case name. */
  headers: readonly string[];
}

/** Who made a request, as a server reads it under {@link CALLER_META_KEY}. */
export interface CallerContext extends EndpointOrigin {
  /** `key:<id>` for an API key, or `anonymous`. */
  owner: string;
  /** The API key's name. */
  keyName?: string;
  /** The person the key belongs to. */
  userId?: string;
  /** The allow-listed headers the client sent. Their values are the client's own claims. */
  headers: Record<string, string>;
}

/** A request's params, as far as this module reads them. */
type MetaParams = { _meta?: Record<string, unknown> } | undefined;

/** Sends one upstream request's caller to the servers the request reaches. */
export interface CallerForwarder {
  /**
   * Readies the request's params for a server.
   *
   * @typeParam P - The params.
   * @param name - The server, as the endpoint exposes it.
   * @param params - The params; not mutated.
   * @returns The params without a caller the client claimed.
   *
   * @remarks
   * For a server that is told its caller, they also carry the real one and the trace.
   */
  params<P extends MetaParams>(name: string, params: P): P;
  /**
   * Picks how the SDK client's cache is used for one of the list methods.
   *
   * @param name - The server.
   * @returns For a server told its caller, options that always ask it.
   *
   * @remarks
   * Such a server's answer may differ by caller. It is still stored: `callTool` reads the listed schemas from there.
   */
  listOptions(name: string): CacheableRequestOptions | undefined;
  /**
   * Picks how the SDK client's cache is used for `resources/read`.
   *
   * @param name - The server.
   * @returns For a server told its caller, options that neither read nor write the cache, which is keyed by URI alone.
   */
  readOptions(name: string): CacheableRequestOptions | undefined;
}

/**
 * Picks the allow-listed headers a request carries.
 *
 * @param req - The request, if it came over HTTP.
 * @param allowed - Lower-case header names.
 * @returns The request's values, by name; a header it does not carry is left out.
 */
function allowedHeaders(req: NodeRequest | undefined, allowed: readonly string[]): Record<string, string> {
  const sent = req?.headers ?? {};
  const picked: Record<string, string> = {};
  for (const name of allowed) {
    const value = Object.hasOwn(sent, name) ? sent[name] : undefined;
    if (value !== undefined) {
      picked[name] = Array.isArray(value) ? value.join(', ') : value;
    }
  }
  return picked;
}

/**
 * Describes who a request is from.
 *
 * @param req - The request, if it came over HTTP.
 * @param forwarding - The endpoint it came in by, and the headers to pass on.
 * @returns The caller, without the fields that have no value.
 */
function callerContext(req: NodeRequest | undefined, { headers, ...origin }: CallerForwarding): CallerContext {
  const { owner, keyName, userId } = requestCaller(req);
  return {
    owner,
    ...(keyName === null ? {} : { keyName }),
    ...(userId === null ? {} : { userId }),
    ...origin,
    headers: allowedHeaders(req, headers),
  };
}

/**
 * Removes a caller the client claimed to be.
 *
 * @typeParam P - The params.
 * @param params - The params; not mutated.
 * @returns The params as they came when they claim nobody, else a copy without {@link CALLER_META_KEY}.
 */
export function withoutClaimedCaller<P extends MetaParams>(params: P): P {
  const meta = params?._meta;
  const claimsNobody = meta === undefined || !Object.hasOwn(meta, CALLER_META_KEY);
  if (claimsNobody) {
    return params;
  }
  const { [CALLER_META_KEY]: _claimed, ...rest } = meta;
  return { ...params, _meta: rest };
}

/**
 * Starts forwarding the upstream request being answered to the servers it reaches: its caller and its trace.
 *
 * @param forwardingOf - What the named server is sent; null when it is not told its caller.
 * @param meta - The request's `_meta`, which may name its trace.
 * @returns The request's forwarder.
 */
export function callerForwarder(
  forwardingOf: (name: string) => CallerForwarding | null,
  meta: Record<string, unknown> | undefined,
): CallerForwarder {
  const req = currentNodeRequest();
  // One trace for the whole request, however many servers a merged list asks.
  let trace: TraceContext | undefined;
  return {
    params: (name, params) => {
      const kept = withoutClaimedCaller(params);
      const forwarding = forwardingOf(name);
      if (forwarding === null) {
        return kept;
      }
      trace ??= traceOf(meta ?? {}, req?.headers ?? {});
      return {
        ...kept,
        _meta: { ...withTrace(kept?._meta, trace), [CALLER_META_KEY]: callerContext(req, forwarding) },
      };
    },
    listOptions: (name) => (forwardingOf(name) === null ? undefined : { cacheMode: 'refresh' }),
    readOptions: (name) => (forwardingOf(name) === null ? undefined : { cacheMode: 'bypass' }),
  };
}
