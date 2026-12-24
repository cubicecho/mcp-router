import { currentNodeRequest } from '@cubicecho/mcp-host';
import { requestCaller } from '../core/request-caller.ts';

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

/**
 * Readies one upstream request's params for the server it is sent to.
 *
 * @typeParam P - The params.
 * @param name - The server, as the endpoint exposes it.
 * @param params - The params; not mutated.
 * @returns The params without a caller the client claimed, and with the real one where the server is told it.
 */
export type ForwardCaller = <P extends MetaParams>(name: string, params: P) => P;

/**
 * Picks the allow-listed headers a request carries.
 *
 * @param allowed - Lower-case header names.
 * @returns The current request's values, by name; a header it does not carry is left out.
 */
function allowedHeaders(allowed: readonly string[]): Record<string, string> {
  const sent = currentNodeRequest()?.headers ?? {};
  const picked: Record<string, string> = {};
  for (const name of allowed) {
    const value = sent[name];
    if (value !== undefined) {
      picked[name] = Array.isArray(value) ? value.join(', ') : value;
    }
  }
  return picked;
}

/**
 * Describes who the current request is from.
 *
 * @param forwarding - The endpoint it came in by, and the headers to pass on.
 * @returns The caller, without the fields that have no value.
 */
function callerContext({ headers, ...origin }: CallerForwarding): CallerContext {
  const { owner, keyName, userId } = requestCaller(currentNodeRequest());
  return {
    owner,
    ...(keyName === null ? {} : { keyName }),
    ...(userId === null ? {} : { userId }),
    ...origin,
    headers: allowedHeaders(headers),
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
 * Starts forwarding one upstream request's caller to the servers it reaches.
 *
 * @param forwardingOf - What the named server is sent; null when it is not told its caller.
 * @returns Readies the request's params for a server. Called while the request is being answered.
 */
export function callerForwarder(forwardingOf: (name: string) => CallerForwarding | null): ForwardCaller {
  return (name, params) => {
    const kept = withoutClaimedCaller(params);
    const forwarding = forwardingOf(name);
    if (forwarding === null) {
      return kept;
    }
    return { ...kept, _meta: { ...kept?._meta, [CALLER_META_KEY]: callerContext(forwarding) } };
  };
}
