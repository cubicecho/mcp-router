import {
  badInput,
  graphqlLogger,
  type IntrospectionGateOptions,
  REQUEST_ID,
  useIntrospectionGate,
  useOperationLimits,
} from '@cubicecho/server-kit/graphql';
import type { Request } from 'express';
import type { GraphQLSchema } from 'graphql';
import { createYoga } from 'graphql-yoga';
import { ConflictingKeysError } from '../auth/caller.ts';
import { isProduction } from '../config/env.ts';
import { CALLER_OPERATOR, type Context, type ContextFactory } from '../core/context.ts';

/** The path /graphql is served at. */
export const GRAPHQL_PATH = '/graphql';

/** What Express hands Yoga alongside the fetch request. */
interface ServerContext {
  /** Absent when a test calls `yoga.fetch`. */
  req?: Request;
}

/**
 * The introspection gate's `allow`: in production only a signed-in operator may read the schema.
 *
 * The gate asks it only for a document that names `__schema` or `__type`, so building a context a second time
 * costs nothing on ordinary traffic. An agent's API key reads the operations it was written for and has no use
 * for the schema, so it is refused too. A caller the factory refuses — two different keys — is the caller's
 * fault and is answered `false`; anything else is the server's error and fails the request, as the context hook
 * below does.
 *
 * @param contextFor - The factory both doors use, so the caller is read the same way here as in a resolver.
 * @returns The gate's `allow`.
 */
function isPerson(contextFor: ContextFactory): NonNullable<IntrospectionGateOptions<ServerContext>['allow']> {
  return async (request, { req }) => {
    try {
      const { caller } = await contextFor(request.headers, req?.ip);
      return caller === CALLER_OPERATOR;
    } catch (error) {
      // Same mapping as the context hook below: only a key conflict is a caller's fault; anything else is the
      // server's error and fails the request rather than being silently refused.
      if (error instanceof ConflictingKeysError) {
        return false;
      }
      throw error;
    }
  };
}

/**
 * Builds the Yoga handler for /graphql.
 *
 * @param schema - The permission-wrapped schema.
 * @param contextFor - Builds a request's context; /admin/mcp uses the same one.
 * @returns The Yoga instance, callable as Express middleware.
 */
export function createGraphQLHandler(schema: GraphQLSchema, contextFor: ContextFactory) {
  return createYoga<ServerContext, Context>({
    schema,
    graphqlEndpoint: GRAPHQL_PATH,
    graphiql: isProduction() === false,
    // Masked errors are logged here with their real cause. Variables never are.
    logging: graphqlLogger(),
    requestId: REQUEST_ID,
    // Only a person introspects in production; development keeps GraphiQL and the open schema (graphql.md).
    plugins: [
      useOperationLimits(),
      ...(isProduction() ? [useIntrospectionGate<ServerContext>({ allow: isPerson(contextFor) })] : []),
    ],
    context: async ({ request, req }) => {
      try {
        // Express's view of the client, which honours TRUST_PROXY.
        return await contextFor(request.headers, req?.ip);
      } catch (error) {
        throw error instanceof ConflictingKeysError ? badInput(error.message) : error;
      }
    },
  });
}
