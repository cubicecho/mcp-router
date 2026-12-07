import { CALLER_AGENT, CALLER_OPERATOR, type Identity } from '../core/context.ts';
import { Role } from '../db/tables/users.ts';
import { type Auth, KEY_PREFIX, sessionUser } from './better-auth.ts';
import { hasManageScope, IMPORTED_KEY_OWNER, isEnvironmentKey } from './keys.ts';

/** The header a machine caller may send its key in, beside or instead of `Authorization: Bearer`. */
export const API_KEY_HEADER = 'x-api-key';
/** The scheme a key or a session token is sent under. */
const BEARER_SCHEME = /^bearer\s+/i;

/** Nobody: no credential, or one that does not hold. */
export const ANONYMOUS: Readonly<Identity> = Object.freeze({
  caller: null,
  userId: null,
  role: null,
  keyId: null,
  canManage: false,
});

/** A request that sent a key two ways, and the two differ. Each door answers it in its own format. */
export class ConflictingKeysError extends Error {
  /** Builds the error. */
  constructor() {
    super('The request sends two different keys, in Authorization and x-api-key. Send one.');
    this.name = 'ConflictingKeysError';
  }
}

/** The credentials a request presents. */
interface Presented {
  /** From `Authorization: Bearer`: an API key, or a person's session token. */
  bearer: string | null;
  /** From `x-api-key`: only ever an API key. */
  apiKey: string | null;
}

/**
 * Reads the credentials a request presents.
 *
 * @param headers - The request's headers.
 * @returns The bearer and `x-api-key` values, each null when absent or blank.
 * @throws {@link ConflictingKeysError} When both are sent and differ.
 */
function presented(headers: Headers): Presented {
  const authorization = headers.get('authorization') ?? '';
  const hasBearer = BEARER_SCHEME.test(authorization);
  const bearer = hasBearer ? authorization.replace(BEARER_SCHEME, '').trim() : '';
  const apiKey = headers.get(API_KEY_HEADER)?.trim() ?? '';
  const isConflicting = bearer !== '' && apiKey !== '' && bearer !== apiKey;
  if (isConflicting) {
    throw new ConflictingKeysError();
  }
  return { bearer: bearer === '' ? null : bearer, apiKey: apiKey === '' ? null : apiKey };
}

/**
 * Whether an account is an admin now, so demoting a key's owner takes the key's scope with it.
 *
 * @param auth - The auth instance.
 * @param userId - The account.
 * @returns Their role is admin.
 */
async function isAdminUser(auth: Auth, userId: string): Promise<boolean> {
  const { internalAdapter } = await auth.$context;
  const user = await internalAdapter.findUserById(userId);
  return user !== null && 'role' in user && user.role === Role.Admin;
}

/**
 * Checks an API key with better-auth's api-key plugin.
 *
 * @param auth - The auth instance.
 * @param key - The key as the request sent it.
 * @returns An agent for a live key, or nobody for one that is unknown, revoked or expired.
 */
async function keyIdentity(auth: Auth, key: string): Promise<Identity> {
  const { valid, key: verified } = await auth.api.verifyApiKey({ body: { key } });
  const isRefused = valid === false || verified === null;
  if (isRefused) {
    return ANONYMOUS;
  }
  const userId = verified.referenceId === IMPORTED_KEY_OWNER ? null : verified.referenceId;
  // MCP_ROUTER_API_KEY's key manages with no one behind it: the operator who set the variable vouches for it.
  const canManage =
    isEnvironmentKey(verified.referenceId, verified.metadata) ||
    (userId !== null && hasManageScope(verified.metadata) && (await isAdminUser(auth, userId)));
  return { caller: CALLER_AGENT, userId, role: null, keyId: verified.id, canManage };
}

/**
 * Reads who a request to /graphql or /admin/mcp is from.
 *
 * @param auth - The auth instance for this request.
 * @param headers - The request's headers.
 * @returns The operator for a live session, an agent for a live API key, or nobody.
 * @throws {@link ConflictingKeysError} When the request sends two different keys.
 *
 * @remarks
 * `x-api-key` is only ever a key, and one that does not hold is nobody, never a fall through to a session. A bearer
 * that starts with the router's key prefix is a key too. Any other bearer is tried as a session first, then as a key:
 * a key imported from the old router token has no prefix.
 */
export async function readCaller(auth: Auth, headers: Headers): Promise<Identity> {
  const { bearer, apiKey } = presented(headers);
  if (apiKey !== null) {
    return keyIdentity(auth, apiKey);
  }
  if (bearer === null) {
    return ANONYMOUS;
  }
  if (bearer.startsWith(KEY_PREFIX)) {
    return keyIdentity(auth, bearer);
  }
  const user = await sessionUser(auth, headers);
  if (user !== null) {
    const canManage = user.role === Role.Admin;
    return { caller: CALLER_OPERATOR, userId: user.userId, role: user.role, keyId: null, canManage };
  }
  return keyIdentity(auth, bearer);
}

/**
 * Reads the machine caller a request to the proxied MCP endpoints is from, by its API key alone. A session is never
 * read there: MCP clients carry keys. On a trusted network the guard lets every request through without asking.
 *
 * @param auth - The auth instance for this request.
 * @param headers - The request's headers.
 * @returns An agent for a live key, or nobody.
 * @throws {@link ConflictingKeysError} When the request sends two different keys.
 */
export async function readKeyCaller(auth: Auth, headers: Headers): Promise<Identity> {
  const { bearer, apiKey } = presented(headers);
  const candidate = apiKey ?? bearer;
  return candidate === null ? ANONYMOUS : keyIdentity(auth, candidate);
}
