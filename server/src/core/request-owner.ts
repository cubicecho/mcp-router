/**
 * Who a proxied MCP request is from, as the guard in front of `/mcp` read it, kept per request so the gateway can bind
 * a session handle to the credential that opened it.
 */

/** The owner of a request no credential was read for: an open `/mcp`, or a test reaching an endpoint directly. */
export const ANONYMOUS_OWNER = 'anonymous';

/** Each guarded request's owner, dropped with the request. */
const owners = new WeakMap<object, string>();

/**
 * Notes who a request is from.
 *
 * @param req - The Node request.
 * @param owner - The owner: `key:<id>` for an API key, `user:<id>` for a person.
 */
export function setRequestOwner(req: object, owner: string): void {
  owners.set(req, owner);
}

/**
 * Reads who a request is from.
 *
 * @param req - The Node request, or undefined when the call reached the endpoint without one.
 * @returns The owner noted for it, else {@link ANONYMOUS_OWNER}.
 */
export function requestOwner(req: object | undefined): string {
  return (req === undefined ? undefined : owners.get(req)) ?? ANONYMOUS_OWNER;
}

/**
 * Names the owner of a credential.
 *
 * @param identity - The key's id and the person's id; either may be null.
 * @returns `key:<id>` when there is a key, else `user:<id>` when there is a person, else {@link ANONYMOUS_OWNER}.
 */
export function ownerOf(identity: { keyId: string | null; userId: string | null }): string {
  if (identity.keyId !== null) {
    return `key:${identity.keyId}`;
  }
  if (identity.userId !== null) {
    return `user:${identity.userId}`;
  }
  return ANONYMOUS_OWNER;
}
