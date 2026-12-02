import {
  DeleteOutcome,
  OidcPairingErrorCode,
  PAIRING_DEFAULTS,
  PairingFailure,
  ProviderSource,
} from '@cubicecho/better-auth-oidc-pairing';
import { isSetUp, throttle } from '@cubicecho/server-kit/auth';
import { badInput } from '@cubicecho/server-kit/graphql';
import { oidcRedirectUri } from '@cubicecho/server-kit/http';
import { ErrorCode } from '@mcp-router/shared';
import { isAPIError } from 'better-auth/api';
import {
  GraphQLBoolean,
  GraphQLEnumType,
  GraphQLError,
  type GraphQLFieldConfigMap,
  GraphQLInt,
  GraphQLList,
  GraphQLNonNull,
  GraphQLObjectType,
  GraphQLString,
} from 'graphql';
import { AuthFlow } from '../auth/flows.ts';
import { OIDC_PROVIDER_ID } from '../config/env.ts';
import type { Context } from '../core/context.ts';
import { handField } from '../graphql/hand-field.ts';

// Pairing the router with OIDC providers from the UI: paste the setup URL a provider gave you, and its button appears on
// the login page without a restart. The work is @cubicecho/better-auth-oidc-pairing's, through `auth.api`; this is the
// GraphQL over it. Who may is `mayChangeSignIn` (auth/admin.ts), which the plugin asks.

/** Where a provider came from. The GraphQL enum `SsoSource` has the same values. */
export const SsoSource = { Env: 'ENV', Paired: 'PAIRED' } as const;
/** One of the values in `SsoSource`. */
export type SsoSource = (typeof SsoSource)[keyof typeof SsoSource];

/** What deleting a client at the provider may say without it being worth a warning. */
const QUIET_OUTCOMES: readonly string[] = [DeleteOutcome.Removed, DeleteOutcome.AlreadyGone, DeleteOutcome.NotManaged];

/** The failures a provider answered a pairing with. */
const PAIRING_FAILURES: readonly string[] = Object.values(PairingFailure);

/** How the plugin's own refusals are answered, by its code. */
const REFUSAL_CODES: Readonly<Partial<Record<string, ErrorCode>>> = {
  [OidcPairingErrorCode.NotAllowed]: ErrorCode.Forbidden,
  [OidcPairingErrorCode.AlreadyPaired]: ErrorCode.Conflict,
  [OidcPairingErrorCode.TooManyProviders]: ErrorCode.Conflict,
  [OidcPairingErrorCode.NoSuchProvider]: ErrorCode.NotFound,
  // About the router, not a row: changed in the environment, never here.
  [OidcPairingErrorCode.SetByEnvironment]: ErrorCode.Forbidden,
  [PairingFailure.RateLimited]: ErrorCode.TooManyRequests,
};

/** What a caller who may not pair is told. */
const ADMIN_ONLY = 'Only the admin can change how people sign in.';
/** What someone pairing a router with no account is told without the right code. */
const SETUP_ONLY = 'Give the setup code to pair a provider before the router is set up.';

const SsoSourceType = new GraphQLEnumType({
  name: 'SsoSource',
  description: 'Where an OIDC provider comes from.',
  values: {
    ENV: { value: SsoSource.Env, description: "OIDC_ISSUER in the server's environment. Read-only from the UI." },
    PAIRED: { value: SsoSource.Paired, description: 'Paired from a setup URL.' },
  },
});

const SsoProviderSetupType = new GraphQLObjectType({
  name: 'SsoProviderSetup',
  description: 'An OIDC provider the router signs in with, as someone setting sign-in up sees it.',
  fields: {
    providerId: { type: new GraphQLNonNull(GraphQLString), description: 'What `unpairSso` takes.' },
    name: { type: new GraphQLNonNull(GraphQLString), description: "What the login page's button calls it." },
    source: { type: new GraphQLNonNull(SsoSourceType) },
    issuer: { type: GraphQLString, description: "The provider's issuer URL. Only for a caller who may pair." },
    redirectUri: {
      type: new GraphQLNonNull(GraphQLString),
      description: 'The redirect URI it signs in through. Pairing registers it.',
    },
  },
});

const SsoSetupType = new GraphQLObjectType({
  name: 'SsoSetup',
  description: 'How sign-in through OIDC providers is set up, and whether the caller may change it.',
  fields: {
    providers: { type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(SsoProviderSetupType))) },
    canPair: {
      type: new GraphQLNonNull(GraphQLBoolean),
      description:
        'Whether the caller may pair and unpair providers: the admin, or anyone while there are no accounts.',
    },
    maxProviders: {
      type: new GraphQLNonNull(GraphQLInt),
      description: "How many providers may be paired at once, beside the environment's.",
    },
    envRedirectUri: {
      type: new GraphQLNonNull(GraphQLString),
      description: 'The redirect URI to register with a provider by hand, for an OIDC_ISSUER setup.',
    },
  },
});

/** The arguments of `pairSso`. */
interface PairArgs {
  setupUrl: string;
  setupCode?: string | null;
}

/** The arguments of `unpairSso`. */
interface UnpairArgs {
  providerId: string;
}

/**
 * Answers `SsoSetup` for the caller.
 *
 * @param ctx - The request.
 * @returns The providers, with each issuer only for a caller who may pair.
 */
async function ssoSetup(ctx: Context) {
  const { canPair, providers } = await ctx.auth.api.listOidcProviders({ headers: ctx.headers });
  const baseUrl = ctx.auth.options.baseURL;
  return {
    providers: providers.map(({ providerId, name, source, issuer }) => ({
      providerId,
      name,
      source: source === ProviderSource.Paired ? SsoSource.Paired : SsoSource.Env,
      issuer,
      redirectUri: oidcRedirectUri(baseUrl, providerId),
    })),
    canPair,
    maxProviders: PAIRING_DEFAULTS.maxPairedProviders,
    envRedirectUri: oidcRedirectUri(baseUrl, OIDC_PROVIDER_ID),
  };
}

/**
 * Turns the plugin's refusal into an API error, with the plugin's code as `extensions.reason`.
 *
 * @param error - What the plugin threw.
 * @returns The API error, or `error` itself when it is no refusal.
 */
function pairingError(error: unknown, notAllowed = ADMIN_ONLY): unknown {
  const isOtherError = isAPIError(error) === false;
  if (isOtherError) {
    return error;
  }
  const reason = typeof error.body?.code === 'string' ? error.body.code : undefined;
  if (reason === undefined) {
    return error;
  }
  const fallback = PAIRING_FAILURES.includes(reason) ? ErrorCode.BadUserInput : undefined;
  const code = REFUSAL_CODES[reason] ?? fallback;
  if (code === undefined) {
    return error;
  }
  const message = reason === OidcPairingErrorCode.NotAllowed ? notAllowed : (error.body?.message ?? error.message);
  return new GraphQLError(message, { extensions: { code, reason } });
}

/**
 * The SSO setup query.
 *
 * @returns The fields, for the Query root.
 */
export function ssoQueries(): GraphQLFieldConfigMap<unknown, Context> {
  return {
    ssoSetup: handField<Record<string, never>>({
      type: new GraphQLNonNull(SsoSetupType),
      description:
        'How OIDC sign-in is set up. Readable signed out, so a new router can be paired from its login page.',
      resolve: (_args, ctx) => ssoSetup(ctx),
    }),
  };
}

/**
 * The pairing mutations.
 *
 * @returns The fields, for the Mutation root.
 */
export function ssoMutations(): GraphQLFieldConfigMap<unknown, Context> {
  return {
    pairSso: handField<PairArgs>({
      type: new GraphQLNonNull(SsoSetupType),
      description:
        'Pairs with the provider a setup URL names (`<issuer>#setup=<token>&name=<name>`), beside any already paired. ' +
        'The admin, or, on a router with no account, whoever has the setup code. A refusal says why in `extensions.reason`.',
      args: {
        setupUrl: { type: new GraphQLNonNull(GraphQLString) },
        setupCode: {
          type: GraphQLString,
          description: 'On a router with no account, the setup code, unless OPEN_SETUP is on.',
        },
      },
      resolve: async (args, ctx) => {
        // Each try calls out to an address the caller chose, and may be signed out.
        // Signed out, it is another place to guess the setup code, so it shares that budget.
        throttle(ctx, ctx.caller === null ? AuthFlow.SetUp : AuthFlow.PairSso);
        const setupUrl = args.setupUrl.trim();
        if (setupUrl === '') {
          throw badInput('Paste the setup URL your provider gave you.');
        }
        try {
          const code = args.setupCode?.trim() || null;
          await ctx.auth.setupGate.as(code, () =>
            ctx.auth.api.pairOidcProvider({ body: { setupUrl }, headers: ctx.headers }),
          );
        } catch (error) {
          const isNew = (await isSetUp(ctx.auth)) === false;
          throw pairingError(error, isNew ? SETUP_ONLY : ADMIN_ONLY);
        }
        return ssoSetup(ctx);
      },
    }),
    unpairSso: handField<UnpairArgs>({
      type: new GraphQLNonNull(SsoSetupType),
      description:
        "Deletes the router's client at a paired provider and stops offering it on the login page. Same rule as pairSso.",
      args: { providerId: { type: new GraphQLNonNull(GraphQLString) } },
      resolve: async ({ providerId }, ctx) => {
        try {
          const { deletedAtProvider } = await ctx.auth.api.unpairOidcProvider({
            body: { providerId },
            headers: ctx.headers,
          });
          const isNoteworthy = QUIET_OUTCOMES.includes(deletedAtProvider) === false;
          if (isNoteworthy) {
            console.warn(`[auth] the provider did not delete the client for ${providerId}: ${deletedAtProvider}`);
          }
        } catch (error) {
          throw pairingError(error);
        }
        return ssoSetup(ctx);
      },
    }),
  };
}
