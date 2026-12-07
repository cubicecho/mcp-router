import { createHttpHandler, type McpHttpHandler } from '@cubicecho/graphql-mcp';
import { contextFromRequest, toolOptions } from '@cubicecho/server-kit/mcp';
import { ROUTER_NAME } from '@mcp-router/shared';
import type { GraphQLSchema } from 'graphql';
import type { ContextFactory } from '../core/context.ts';
import { SERVER_VERSION } from '../core/version.ts';

// The router's own management API as MCP tools, at /admin/mcp: the same permissioned schema /graphql serves, so an
// agent can install, inspect and restart servers. Not to be confused with /mcp, which proxies the installed servers.

/** What an agent is offered. A listing, not a lock: permissions.ts is the lock. */
export const ADMIN_TOOLS: readonly string[] = Object.freeze([
  'Query.routerStatus',
  'Query.servers',
  'Query.serverRuntimes',
  'Query.serverTools',
  'Query.serverResources',
  'Query.serverPrompts',
  'Query.serverActivity',
  'Query.workspaces',
  'Query.workspaceTools',
  'Query.registries',
  'Query.registryServers',
  'Query.registryServer',
  'Query.lanServers',
  'Mutation.installServer',
  'Mutation.updateServer',
  'Mutation.deleteServer',
  'Mutation.restartServer',
  'Mutation.saveWorkspace',
  'Mutation.deleteWorkspace',
  'Mutation.reloadConfig',
]);

/** Orientation for generated fields, which only describe themselves as "the `servers` query". Keyed by tool name. */
const HINTS: Readonly<Record<string, string>> = {
  servers:
    'Every installed MCP server: how the router reaches it and whether it is on. Never its sign-in tokens. Its live state is `server_runtimes`; the tools about one server take its `id` from here.',
  workspaces:
    'Every workspace: a chosen set of servers served together at /mcp/w/<slug>. Save one with `save_workspace`; the tools about one workspace take its `id` from here.',
  registries: 'The registries the router can install from. Browse one with `registry_servers`.',
  delete_workspace: 'Deletes a workspace; its servers stay installed.',
};

/**
 * Builds the /admin/mcp handler over the permissioned schema.
 *
 * @param schema - The same instance /graphql serves.
 * @param contextFor - The context factory /graphql uses, so the caller is read the same way.
 * @returns An Express-compatible handler with `close()`.
 */
export function createAdminMcpHandler(schema: GraphQLSchema, contextFor: ContextFactory): McpHttpHandler {
  return createHttpHandler({
    ...toolOptions({ hints: HINTS }),
    schema,
    name: `${ROUTER_NAME}-admin`,
    version: SERVER_VERSION,
    contextFromRequest: contextFromRequest(contextFor),
    include: [...ADMIN_TOOLS],
  });
}
