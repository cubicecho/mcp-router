import { conflict } from '@cubicecho/server-kit/graphql';
import { installRequestSchema, oauthStartRequestSchema, updateServerRequestSchema } from '@mcp-router/shared';
import { GraphQLUUID } from '@vantreeseba/drizzle-graphql';
import { eq } from 'drizzle-orm';
import {
  GraphQLBoolean,
  type GraphQLFieldConfigMap,
  GraphQLNonNull,
  type GraphQLObjectType,
  GraphQLString,
} from 'graphql';
import { serverFromRow, serverToRow } from '../../config/rows.ts';
import { applyServerUpdate } from '../../config/server-update.ts';
import type { Context } from '../../core/context.ts';
import { parseOrThrow } from '../../core/validation.ts';
import { servers } from '../../db/tables/servers.ts';
import { listServerPrompts, listServerResources, listServerTools } from '../../gateway/listings.ts';
import { buildInstalledConfig, resolveServerName, uninstall } from '../../installer/installer.ts';
import { constraintError } from '../database-errors.ts';
import { handField, type PageArgs, page } from '../hand-field.ts';
import { requireServer, requireServerRow, runtimeFrom, runtimeOf, selectedRow } from '../lookups.ts';
import {
  ActivityEntryType,
  EditServerInputType,
  InstallServerInputType,
  listOf,
  McpPromptType,
  McpResourceListingType,
  McpToolType,
  OAuthStartType,
  ServerRuntimeType,
} from '../types.ts';
import { settleWrite, withoutNulls } from '../write-hooks.ts';

/** A field about one server. */
interface ServerArgs {
  id: string;
}

/** The `id` argument of every field about one server. */
const ID_ARG = { id: { type: new GraphQLNonNull(GraphQLUUID), description: "The server's id." } };

/**
 * Writes a server's row and has the gateway take it in.
 *
 * @param ctx - The request.
 * @param write - The statement. A taken name or a missing registry is refused with its code.
 * @returns The row's id.
 */
async function writeServer(ctx: Context, write: () => Promise<Array<{ id: string }>>): Promise<string> {
  let written: Array<{ id: string }>;
  try {
    written = await write();
  } catch (error) {
    throw constraintError(error) ?? error;
  }
  const [row] = written;
  if (row === undefined) {
    throw new Error('A server write returned no row.');
  }
  await settleWrite(ctx);
  return row.id;
}

/**
 * The server queries the generated CRUD can't answer: what the gateway reports about each server.
 *
 * @returns The fields, for the Query root.
 */
export function serverQueries(): GraphQLFieldConfigMap<unknown, Context> {
  return {
    serverRuntimes: handField<PageArgs>({
      type: listOf(ServerRuntimeType),
      description: "Every server's live state: whether it runs, its last error and its call counts.",
      paged: true,
      resolve: ({ limit }, ctx) => page(ctx.manager.statusAll(), limit).map(runtimeFrom),
    }),
    serverRuntime: handField<ServerArgs>({
      type: new GraphQLNonNull(ServerRuntimeType),
      description: "One server's live state.",
      args: ID_ARG,
      resolve: ({ id }, ctx) => runtimeOf(ctx, id),
    }),
    serverTools: handField<ServerArgs & PageArgs>({
      type: listOf(McpToolType),
      description: 'The tools a server offers, asked of it now. Starts it if it is stopped.',
      args: ID_ARG,
      paged: true,
      resolve: async ({ id, limit }, ctx) => page(await listServerTools(ctx.manager, requireServer(ctx, id)), limit),
    }),
    serverResources: handField<ServerArgs & PageArgs>({
      type: new GraphQLNonNull(McpResourceListingType),
      description: 'The resources and resource templates a server offers, asked of it now. `limit` applies to each.',
      args: ID_ARG,
      paged: true,
      resolve: async ({ id, limit }, ctx) => {
        const listing = await listServerResources(ctx.manager, requireServer(ctx, id));
        return { resources: page(listing.resources, limit), resourceTemplates: page(listing.resourceTemplates, limit) };
      },
    }),
    serverPrompts: handField<ServerArgs & PageArgs>({
      type: listOf(McpPromptType),
      description: 'The prompts a server offers, asked of it now.',
      args: ID_ARG,
      paged: true,
      resolve: async ({ id, limit }, ctx) => page(await listServerPrompts(ctx.manager, requireServer(ctx, id)), limit),
    }),
    serverActivity: handField<ServerArgs & PageArgs>({
      type: listOf(ActivityEntryType),
      description:
        'The calls recorded for a server since the router started, kept in memory only. For a caller who may manage servers.',
      args: ID_ARG,
      paged: true,
      resolve: ({ id, limit }, ctx) => page(ctx.manager.getActivity(requireServer(ctx, id).id), limit),
    }),
  };
}

/** The arguments of `installServer`. */
interface InstallArgs {
  input: Record<string, unknown>;
}

/** The arguments of `updateServer`. */
interface UpdateArgs extends ServerArgs {
  input: unknown;
}

/** The arguments of `startServerOAuth`. */
interface OAuthStartArgs extends ServerArgs {
  origin: string;
}

/**
 * The server mutations: installing, editing and removing a server, and acting on the running one.
 *
 * @param Server - The generated server type, which the writes answer with.
 * @returns The fields, for the Mutation root.
 */
export function serverMutations(Server: GraphQLObjectType): GraphQLFieldConfigMap<unknown, Context> {
  return {
    installServer: handField<InstallArgs>({
      type: new GraphQLNonNull(Server),
      description:
        'Installs a server from a registry, npm or PyPI, or adds a remote one by its address, and starts serving it at /mcp/<name>.',
      args: { input: { type: new GraphQLNonNull(InstallServerInputType) } },
      resolve: async ({ input }, ctx, info) => {
        const request = parseOrThrow(installRequestSchema, withoutNulls(input), 'Install');
        const name = resolveServerName(request);
        const taken = await ctx.db.select({ id: servers.id }).from(servers).where(eq(servers.name, name)).limit(1);
        const isTaken = taken.length > 0;
        if (isTaken) {
          throw conflict(`Server "${name}" already exists.`);
        }
        const installerDeps = {
          dataDir: ctx.dataDir,
          registryClient: ctx.registryClient,
          getRegistry: (registry: string) => ctx.store.getRegistry(registry),
        };
        const config = await buildInstalledConfig({ ...request, name }, installerDeps);
        const id = await writeServer(ctx, () =>
          ctx.db.insert(servers).values(serverToRow(config)).returning({ id: servers.id }),
        );
        return selectedRow(info, ctx, 'servers', id);
      },
    }),
    updateServer: handField<UpdateArgs>({
      type: new GraphQLNonNull(Server),
      description:
        "Edits a server. Moving a remote's URL to another origin signs it out, and so does changing its OAuth client.",
      args: { ...ID_ARG, input: { type: new GraphQLNonNull(EditServerInputType) } },
      resolve: async ({ id, input }, ctx, info) => {
        const row = await requireServerRow(ctx, id);
        const update = parseOrThrow(updateServerRequestSchema, input, 'Server edit');
        const next = applyServerUpdate(serverFromRow(row), update);
        await writeServer(ctx, () =>
          ctx.db.update(servers).set(serverToRow(next)).where(eq(servers.id, row.id)).returning({ id: servers.id }),
        );
        return selectedRow(info, ctx, 'servers', row.id);
      },
    }),
    deleteServer: handField<ServerArgs>({
      type: new GraphQLNonNull(Server),
      description:
        'Removes a server: stops it, forgets its sign-in and deletes its installed package. Answers with it as it was.',
      args: ID_ARG,
      resolve: async ({ id }, ctx, info) => {
        const row = await requireServerRow(ctx, id);
        const before = await selectedRow(info, ctx, 'servers', row.id);
        await ctx.db.delete(servers).where(eq(servers.id, row.id));
        // Before the uninstall: the reconcile is what closes the child, and removing its install directory out from
        // under a live process leaves a half-deleted server.
        await settleWrite(ctx);
        ctx.oauth.forget(row.id);
        await uninstall(ctx.dataDir, row.name);
        return before;
      },
    }),
    restartServer: handField<ServerArgs>({
      type: new GraphQLNonNull(ServerRuntimeType),
      description: 'Stops a server and connects it again with its current config.',
      args: ID_ARG,
      resolve: async ({ id }, ctx) => {
        await ctx.manager.restart(requireServer(ctx, id).id);
        return runtimeOf(ctx, id);
      },
    }),
    clearServerActivity: handField<ServerArgs>({
      type: new GraphQLNonNull(GraphQLBoolean),
      description: "Empties a server's in-memory activity log. Always true.",
      args: ID_ARG,
      resolve: ({ id }, ctx) => {
        ctx.manager.clearActivity(requireServer(ctx, id).id);
        return true;
      },
    }),
    startServerOAuth: handField<OAuthStartArgs>({
      type: new GraphQLNonNull(OAuthStartType),
      description:
        "Starts a remote server's OAuth sign-in. Open the answer's authorizationUrl in a window; the login sends it back to /oauth/callback.",
      args: {
        ...ID_ARG,
        origin: {
          type: new GraphQLNonNull(GraphQLString),
          description: "The UI's own origin. The sign-in window reports back to it.",
        },
      },
      resolve: ({ id, origin }, ctx) => {
        const request = parseOrThrow(oauthStartRequestSchema, { origin }, 'Sign-in');
        return ctx.oauth.start(requireServer(ctx, id).id, request.origin);
      },
    }),
    checkServerOAuth: handField<ServerArgs>({
      type: new GraphQLNonNull(ServerRuntimeType),
      description:
        'Asks a remote server, without a token, whether it wants a sign-in. The add dialog calls it after an install.',
      args: ID_ARG,
      resolve: async ({ id }, ctx) => {
        await ctx.oauth.check(requireServer(ctx, id).id);
        return runtimeOf(ctx, id);
      },
    }),
    signOutServerOAuth: handField<ServerArgs>({
      type: new GraphQLNonNull(ServerRuntimeType),
      description: "Forgets a remote server's tokens. Its next call asks for a sign-in again.",
      args: ID_ARG,
      resolve: async ({ id }, ctx) => {
        await ctx.oauth.signOut(requireServer(ctx, id).id);
        return runtimeOf(ctx, id);
      },
    }),
  };
}
