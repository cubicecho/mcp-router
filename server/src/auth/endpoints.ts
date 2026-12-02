import { applyBetterAuthGraphQL, betterAuthGraphQL, type OperationOptions } from '@cubicecho/graphql-better-auth';
import { throttle } from '@cubicecho/server-kit/auth';
import { ErrorCode } from '@mcp-router/shared';
import { GraphQLError, type GraphQLSchema } from 'graphql';
import { CALLER_AGENT, type Context } from '../core/context.ts';
import { codedError } from '../core/errors.ts';
import type { DB } from '../db/client.ts';
import { createAuth, sessionUser } from './better-auth.ts';
import { AuthFlow } from './flows.ts';

// better-auth's own endpoints, served as GraphQL by @cubicecho/graphql-better-auth: the last leg of an OIDC
// sign-in, and a person's sessions. Fields and types come from the auth config, so an upgrade moves them with it.

/** The better-auth endpoints served, by name. */
export const BETTER_AUTH_OPERATIONS = [
  'verifyOidcSignIn',
  'changeEmail',
  'getSession',
  'listSessions',
  'signOut',
  'revokeSession',
  'revokeSessions',
  'revokeOtherSessions',
];

/** The address the describing instance is built with. Never served: every call goes to the request's own instance. */
const DESCRIBING_URL = 'http://localhost';

/** What a one-time token that cannot be spent is told: the sign-in has to be started again. */
const BAD_SSO_TOKEN = 'Invalid or expired sign-in. Sign in again.';

/** What an API key reaching for a person's sessions is told. */
const SESSION_ONLY = 'Only a person signed in to the router can do this. An API key cannot.';

/**
 * The last leg of an OIDC sign-in: the UI's /auth/sso page spends the one-time token the callback put on its URL. A token
 * that can't be spent is bad input, never UNAUTHENTICATED, which would sign the UI out.
 */
const verifyOidcSignIn: OperationOptions<Context> = {
  around: async (call, next) => {
    throttle(call.context, AuthFlow.VerifyOidcSignIn);
    try {
      return await next();
    } catch (error) {
      throw error instanceof GraphQLError ? codedError(ErrorCode.BadUserInput, BAD_SSO_TOKEN) : error;
    }
  },
};

/** Changes the caller's address, while nothing has verified it: a typo at setup, or the owner's from before 4.0. */
const changeEmail: OperationOptions<Context> = {
  omitArgs: ['callbackURL'],
  around: (call, next) => {
    call.body.newEmail = String(call.body.newEmail).trim().toLowerCase();
    return next();
  },
};

/** Ends the caller's session. Signing out with none is `success: false`, not an error. */
const signOut: OperationOptions<Context> = {
  omitArgs: ['callbackURL', 'disableRedirect', 'state'],
  around: async (call, next) => {
    if ((await sessionUser(call.context.auth, call.context.headers)) === null) {
      return { success: false };
    }
    return next();
  },
};

/**
 * Adds better-auth's endpoints to the schema. Each call goes to the request's own auth instance with the
 * request's headers, which is where better-auth finds the session.
 *
 * @param schema - The schema so far.
 * @param db - The database the describing instance is built over.
 * @returns The schema with them.
 */
export function applyBetterAuthExtension(schema: GraphQLSchema, db: DB): GraphQLSchema {
  // With no `pinned`, so describing never touches the environment's provider.
  const describing = createAuth(db, { baseUrl: DESCRIBING_URL });
  const built = betterAuthGraphQL<Context>(describing, {
    include: BETTER_AUTH_OPERATIONS,
    auth: (context) => context.auth,
    headers: (context) => context.headers,
    before: ({ context }) => {
      if (context.caller === CALLER_AGENT) {
        throw codedError(ErrorCode.Forbidden, SESSION_ONLY);
      }
    },
    operations: { verifyOidcSignIn, signOut, changeEmail },
  });
  return applyBetterAuthGraphQL(schema, built);
}
