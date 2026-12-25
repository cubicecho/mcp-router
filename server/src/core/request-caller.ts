/**
 * Who a request to a server is from, for the gateway to name to that server and to bind a session handle to the
 * credential that opened it. For a proxied MCP request it is what the guard in front of `/mcp` read, kept per request.
 */
import type { Identity } from './context.ts';

/** The owner of a request no credential was read for: an open `/mcp`, or a test reaching an endpoint directly. */
export const ANONYMOUS_OWNER = 'anonymous';

/** Who one request is from. */
export interface RequestCaller {
  /** `key:<id>` for an API key, `user:<id>` for a person, or {@link ANONYMOUS_OWNER}. */
  owner: string;
  /** The API key's name; null without a key, or for a key with no name. */
  keyName: string | null;
  /** The key's owner, or the signed-in person; null for nobody, and for a key no person owns. */
  userId: string | null;
}

/** Nobody. */
const ANONYMOUS_CALLER: Readonly<RequestCaller> = Object.freeze({
  owner: ANONYMOUS_OWNER,
  keyName: null,
  userId: null,
});

/** Each guarded request's caller, dropped with the request. */
const callers = new WeakMap<object, RequestCaller>();

/**
 * Notes who a request is from.
 *
 * @param req - The Node request.
 * @param identity - What its credential was read as.
 */
export function setRequestCaller(req: object, identity: Pick<Identity, 'keyId' | 'keyName' | 'userId'>): void {
  callers.set(req, requestCallerOf(identity));
}

/**
 * Says who a credential's request is from.
 *
 * @param identity - What the credential was read as.
 * @returns The caller; owned by {@link ANONYMOUS_OWNER} for nobody.
 */
export function requestCallerOf(identity: Pick<Identity, 'keyId' | 'keyName' | 'userId'>): RequestCaller {
  return { owner: ownerOf(identity), keyName: identity.keyName, userId: identity.userId };
}

/**
 * Reads who a request is from.
 *
 * @param req - The Node request, or undefined when the call reached the endpoint without one.
 * @returns The caller noted for it, else nobody, owned by {@link ANONYMOUS_OWNER}.
 */
export function requestCaller(req: object | undefined): RequestCaller {
  return (req === undefined ? undefined : callers.get(req)) ?? ANONYMOUS_CALLER;
}

/**
 * Names the owner of a credential.
 *
 * @param identity - The key's id and the person's id; either may be null.
 * @returns `key:<id>` when there is a key, else `user:<id>` when there is a person, else {@link ANONYMOUS_OWNER}.
 */
function ownerOf(identity: Pick<Identity, 'keyId' | 'userId'>): string {
  if (identity.keyId !== null) {
    return `key:${identity.keyId}`;
  }
  if (identity.userId !== null) {
    return `user:${identity.userId}`;
  }
  return ANONYMOUS_OWNER;
}
