import { errorMessage } from '@cubicecho/server-kit/graphql';
import { toHeaders } from '@cubicecho/server-kit/http';
import type { RequestHandler } from 'express';
import type { Identity } from '../core/context.ts';
import { httpBadInput, httpUnauthenticated, sendError } from '../core/errors.ts';
import { setRequestCaller } from '../core/request-caller.ts';
import type { Auth } from './better-auth.ts';
import { ConflictingKeysError, readCaller, readKeyCaller } from './caller.ts';

/** What a request to the proxied MCP endpoints without a live key is told. */
const NEEDS_KEY = 'Send an API key as Authorization: Bearer <key>, or x-api-key. Create one in Settings.';

/** Reads who a request is from, for a guard. */
type ReadIdentity = (auth: Auth, headers: Headers) => Promise<Identity>;

/**
 * Builds a guard that answers a request with no live credential with 401, before the door's own handler.
 *
 * @param auth - The auth instance.
 * @param read - Which credentials the door takes.
 * @param refusal - What a request without one is told.
 * @returns The middleware. Two different keys in one request are a 400.
 */
function credentialGuard(auth: Auth, read: ReadIdentity, refusal: string): RequestHandler {
  return (req, res, next) => {
    read(auth, toHeaders(req.headers))
      .then((identity) => {
        if (identity.caller === null) {
          sendError(res, httpUnauthenticated(refusal));
          return;
        }
        setRequestCaller(req, identity);
        next();
      })
      .catch((error: unknown) => {
        if (error instanceof ConflictingKeysError) {
          sendError(res, httpBadInput(error.message));
          return;
        }
        next(new Error(`Could not check the credential: ${errorMessage(error)}`, { cause: error }));
      });
  };
}

/**
 * Builds the guard of an endpoint open to everyone: it reads who a request is from, and never refuses it.
 *
 * @param auth - The auth instance.
 * @returns The middleware. A request with no key, a dead one or two different ones goes through as nobody.
 */
function openGuard(auth: Auth): RequestHandler {
  return (req, _res, next) => {
    readKeyCaller(auth, toHeaders(req.headers))
      .then((identity) => setRequestCaller(req, identity))
      .catch((error: unknown) => {
        const isUnreadable = !(error instanceof ConflictingKeysError);
        if (isUnreadable) {
          console.warn(`[auth] could not check a key sent to the open /mcp: ${errorMessage(error)}`);
        }
      })
      .finally(() => next());
  };
}

/** How the proxied MCP endpoints' guard treats requests. */
export interface ApiKeyGuardOptions {
  /**
   * Whether the endpoints take clients without a key, read on every request (the `openMcp` setting).
   * @defaultValue never
   */
  isOpen?: () => boolean;
}

/**
 * Builds the API-key guard for the proxied MCP endpoints (/mcp, /mcp/<name>, /mcp/w/<slug>).
 *
 * @param auth - The auth instance, whose api-key plugin checks the key.
 * @param [options] - Whether the endpoints are open.
 * @returns Middleware that passes a request with a live API key, in `Authorization: Bearer` or `x-api-key`, and answers
 * anything else with the JSON error envelope: 401 for no key or a dead one, 400 for two different keys. While
 * the endpoints are open it passes every request, and a live key still says who it is from.
 *
 * @remarks
 * A session never opens these: MCP clients carry keys. The old router token works here because boot imported it as a
 * key.
 */
export function createApiKeyMiddleware(auth: Auth, options: ApiKeyGuardOptions = {}): RequestHandler {
  const guard = credentialGuard(auth, readKeyCaller, NEEDS_KEY);
  const open = openGuard(auth);
  const { isOpen = () => false } = options;
  return (req, res, next) => (isOpen() ? open : guard)(req, res, next);
}

/**
 * Builds the guard for /admin/mcp, the router's own API as MCP tools: an API key or a session opens it, and
 * permissions decide which tools each may call.
 *
 * @param auth - The auth instance.
 * @returns Middleware that answers a request with neither with 401, so an MCP client learns it needs a key.
 */
export function createCallerMiddleware(auth: Auth): RequestHandler {
  return credentialGuard(auth, readCaller, NEEDS_KEY);
}
