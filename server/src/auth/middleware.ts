import { errorMessage } from '@cubicecho/server-kit/graphql';
import { toHeaders } from '@cubicecho/server-kit/http';
import type { RequestHandler } from 'express';
import { isLoopbackHost } from '../config/env.ts';
import type { Identity } from '../core/context.ts';
import { httpBadInput, httpForbidden, httpUnauthenticated, sendError } from '../core/errors.ts';
import { ownerOf, setRequestOwner } from '../core/request-owner.ts';
import type { Auth } from './better-auth.ts';
import { ConflictingKeysError, readCaller, readKeyCaller } from './caller.ts';

/** What a request to the proxied MCP endpoints without a live key is told. */
const NEEDS_KEY = 'Send an API key as Authorization: Bearer <key>, or x-api-key. Create one in Settings.';

/**
 * Tells whether an origin is a loopback one, which a remote attacker cannot forge.
 *
 * @param origin - An `Origin` header value.
 * @returns True for localhost, 127.0.0.1 or ::1 on any port; false for anything else, an unparsable value included.
 */
export function isLoopbackOrigin(origin: string): boolean {
  try {
    return isLoopbackHost(new URL(origin).hostname);
  } catch {
    return false;
  }
}

/**
 * Builds the DNS-rebinding guard for /mcp, which rejects a disallowed `Origin` with 403.
 *
 * @param getAllowedOrigins - The operator-configured origins, read on every request.
 * @returns Middleware that passes requests with no Origin, a loopback one or an allowed one.
 *
 * @remarks
 * Browsers attach an `Origin` header a page cannot spoof, so a rebound request from a malicious site carries that
 * site's origin. Native MCP clients send no Origin at all.
 */
export function createOriginMiddleware(getAllowedOrigins: () => string[]): RequestHandler {
  return (req, res, next) => {
    const header = req.headers.origin;
    const origin = Array.isArray(header) ? header[0] : header;
    const isTrusted = !origin || isLoopbackOrigin(origin) || getAllowedOrigins().includes(origin);
    if (isTrusted) {
      next();
      return;
    }
    sendError(res, httpForbidden(`Origin "${origin}" is not allowed`));
  };
}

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
        // The gateway binds a session handle to the credential that opened it.
        setRequestOwner(req, ownerOf(identity));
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
 * anything else with the JSON error envelope: 401 for no key or a dead one, 400 for two different keys. On a trusted
 * network it passes every request.
 *
 * @remarks
 * A session never opens these: MCP clients carry keys. The old router token works here because boot imported it as a
 * key.
 */
export function createApiKeyMiddleware(auth: Auth, options: ApiKeyGuardOptions = {}): RequestHandler {
  const guard = credentialGuard(auth, readKeyCaller, NEEDS_KEY);
  const { isOpen = () => false } = options;
  return (req, res, next) => (isOpen() ? next() : guard(req, res, next));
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
