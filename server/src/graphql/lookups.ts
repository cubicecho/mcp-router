import { notFound } from '@cubicecho/server-kit/graphql';
import type { ServerStatus, StoredServer, StoredWorkspace } from '@mcp-router/shared';
import { resolveSelection, singularizeMapper } from '@vantreeseba/drizzle-graphql';
import { eq } from 'drizzle-orm';
import type { GraphQLResolveInfo } from 'graphql';
import type { Context } from '../core/context.ts';
import { type ServerRow, servers } from '../db/tables/servers.ts';

// What the hand-written fields look up before they act, refused as NOT_FOUND.

/** A server's live state, with the id and name of the server it is. */
export type ServerRuntime = Omit<ServerStatus, 'config'> & { serverId: string; name: string };

/**
 * Reads a server's live state from the gateway.
 *
 * @param ctx - The request.
 * @param id - The server's id.
 * @returns Its state.
 * @throws NOT_FOUND when the gateway has no such server.
 */
export function runtimeOf(ctx: Pick<Context, 'manager'>, id: string): ServerRuntime {
  const status = ctx.manager.status(id);
  if (status === undefined) {
    throw notFound(`Unknown server ${id}.`);
  }
  return runtimeFrom(status);
}

/**
 * Drops the config from a server's status: `Server` already serves it, without the sign-in's tokens.
 *
 * @param status - The status the gateway reports.
 * @returns The live part, with the server's id and name.
 */
export function runtimeFrom({ config, ...live }: ServerStatus): ServerRuntime {
  return { ...live, serverId: config.id, name: config.name };
}

/**
 * Finds a server the gateway runs.
 *
 * @param ctx - The request.
 * @param id - The server's id.
 * @returns Its config, once the gateway knows it too.
 * @throws NOT_FOUND when the store or the gateway has no such server.
 */
export function requireServer(ctx: Pick<Context, 'store' | 'manager'>, id: string): StoredServer {
  const server = ctx.store.getServer(id);
  const isKnown = server !== undefined && ctx.manager.status(id) !== undefined;
  if (isKnown) {
    return server;
  }
  throw notFound(`Unknown server ${id}.`);
}

/**
 * Finds a workspace as the gateway serves it.
 *
 * @param ctx - The request.
 * @param id - The workspace's id.
 * @returns Its config.
 * @throws NOT_FOUND when there is none.
 */
export function requireWorkspace(ctx: Pick<Context, 'store'>, id: string): StoredWorkspace {
  const workspace = ctx.store.getWorkspace(id);
  if (workspace === undefined) {
    throw notFound(`Unknown workspace ${id}.`);
  }
  return workspace;
}

/**
 * Reads a server's row.
 *
 * @param ctx - The request.
 * @param id - The server's id.
 * @returns The row.
 * @throws NOT_FOUND when there is none.
 */
export async function requireServerRow(ctx: Pick<Context, 'db'>, id: string): Promise<ServerRow> {
  const [row] = await ctx.db.select().from(servers).where(eq(servers.id, id)).limit(1);
  if (row === undefined) {
    throw notFound(`Unknown server ${id}.`);
  }
  return row;
}

/**
 * Reads one row back in the shape a field returning a generated type was asked for, relations included.
 *
 * @param info - The field's resolve info.
 * @param ctx - The request.
 * @param table - The Drizzle schema key of the row's table.
 * @param id - The row's id.
 * @returns The row as the selection wants it, or null when it is gone.
 */
export function selectedRow(info: GraphQLResolveInfo, ctx: Context, table: string, id: string): Promise<unknown> {
  return resolveSelection(info, {
    db: ctx.db,
    table,
    context: ctx,
    where: { id: { eq: id } },
    single: true,
    typeNameMapper: singularizeMapper,
  });
}
