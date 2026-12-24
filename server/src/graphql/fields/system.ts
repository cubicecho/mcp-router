import { type DiscoveryResponse, setDismissedRequestSchema } from '@mcp-router/shared';
import { eq } from 'drizzle-orm';
import { GraphQLBoolean, type GraphQLFieldConfigMap, GraphQLNonNull, GraphQLString } from 'graphql';
import type { Context } from '../../core/context.ts';
import { parseOrThrow } from '../../core/validation.ts';
import { SETTINGS_ROW_ID, settings } from '../../db/tables/settings.ts';
import { withDismissed } from '../../discovery/lan-servers.ts';
import { routerStatus } from '../../gateway/router-status.ts';
import { handField, type PageArgs, page } from '../hand-field.ts';
import { LanDiscoveryType, ReloadResultType, RouterStatusType } from '../types.ts';
import { settleWrite } from '../write-hooks.ts';

/** The arguments of `lanServers`. */
type LanArgs = PageArgs;

/** The arguments of `setLanServerDismissed`. */
interface DismissArgs {
  key: string;
  dismissed: boolean;
}

/**
 * Lists the servers found on the local network, a page of them.
 *
 * @param ctx - The request.
 * @param limit - The request's `limit`.
 * @returns Whether discovery is on, and the servers.
 */
function lanDiscovery(ctx: Context, limit: number | null | undefined): DiscoveryResponse {
  return { enabled: ctx.store.getSettings().lanDiscovery, servers: page(ctx.lanServers.list(), limit) };
}

/**
 * The router-wide queries: its status and the servers found on the network.
 *
 * @returns The fields, for the Query root.
 */
export function systemQueries(): GraphQLFieldConfigMap<unknown, Context> {
  return {
    routerStatus: handField<Record<string, never>>({
      type: new GraphQLNonNull(RouterStatusType),
      description: "The router's version, uptime, server counts, and whether LAN discovery is on.",
      resolve: (_args, ctx) => routerStatus(ctx.store, ctx.manager, ctx.startedAt),
    }),
    lanServers: handField<LanArgs>({
      type: new GraphQLNonNull(LanDiscoveryType),
      description:
        'The MCP servers other hosts on the local network advertise, and whether each was added or dismissed.',
      paged: true,
      resolve: ({ limit }, ctx) => lanDiscovery(ctx, limit),
    }),
  };
}

/**
 * The router-wide mutations: a config reload, and hiding or offering again a server found on the network.
 *
 * @returns The fields, for the Mutation root.
 */
export function systemMutations(): GraphQLFieldConfigMap<unknown, Context> {
  return {
    reloadConfig: handField<Record<string, never>>({
      type: new GraphQLNonNull(ReloadResultType),
      description: 'Re-reads the stored config and reconciles the running servers to it.',
      // The reload emits `change`, which reconciles the gateway (see `reconcileOnChange`).
      resolve: async (_args, ctx) => {
        const state = await ctx.store.reload();
        return { reloaded: true, serverCount: state.servers.length };
      },
    }),
    setLanServerDismissed: handField<DismissArgs & PageArgs>({
      type: new GraphQLNonNull(LanDiscoveryType),
      description:
        'Hides a server found on the network from the offer (`dismissed: true`), or offers it again. Answers with the servers found.',
      args: {
        key: { type: new GraphQLNonNull(GraphQLString), description: "The found server's key." },
        dismissed: { type: new GraphQLNonNull(GraphQLBoolean) },
      },
      paged: true,
      resolve: async ({ key, dismissed, limit }, ctx) => {
        const request = parseOrThrow(setDismissedRequestSchema, { key, dismissed }, 'Dismissal');
        const [row] = await ctx.db.select({ lanDismissed: settings.lanDismissed }).from(settings).limit(1);
        if (row === undefined) {
          throw new Error('The settings row is missing.');
        }
        const lanDismissed = withDismissed(row.lanDismissed, request.key, request.dismissed);
        await ctx.db.update(settings).set({ lanDismissed }).where(eq(settings.id, SETTINGS_ROW_ID));
        await settleWrite(ctx);
        return lanDiscovery(ctx, limit);
      },
    }),
  };
}
