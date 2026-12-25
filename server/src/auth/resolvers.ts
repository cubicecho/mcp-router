import { claimInstance, createSignInLink, isSetUp, spendSignInLink, throttle } from '@cubicecho/server-kit/auth';
import { badInput, forbidden, notFound, unauthenticated } from '@cubicecho/server-kit/graphql';
import { oidcSignInUrl } from '@cubicecho/server-kit/http';
import { createApiKeyRequestSchema } from '@mcp-router/shared';
import { GraphQLDateTime, GraphQLUUID } from '@vantreeseba/drizzle-graphql';
import { asc, eq } from 'drizzle-orm';
import {
  GraphQLBoolean,
  GraphQLEnumType,
  type GraphQLFieldConfigMap,
  GraphQLInt,
  GraphQLList,
  GraphQLNonNull,
  type GraphQLNullableType,
  GraphQLObjectType,
  GraphQLString,
} from 'graphql';
import { z } from 'zod';
import { type Context, PEOPLE_ONLY } from '../core/context.ts';
import { parseOrThrow } from '../core/validation.ts';
import { Role, users } from '../db/tables/users.ts';
import { handField } from '../graphql/hand-field.ts';
import { deleteUser, setUserRole } from './admin.ts';
import { AuthFlow } from './flows.ts';
import { type ApiKeySummary, createKey, type KeyAccess, listKeys, revokeKey } from './keys.ts';

// Signing in to the UI, the signed-in person, and the API keys machine callers use. better-auth's own endpoints (the
// last leg of an OIDC sign-in, sessions, signing out) are served beside these by endpoints.ts.

/** What a link that can't be spent is told, whichever way it is wrong. */
const BAD_LINK = 'This sign-in link has been used, has expired, or was never made. Make another.';

/**
 * Wraps a type as non-null.
 *
 * @typeParam T - The type.
 * @param type - The type.
 * @returns `type!`.
 */
const required = <T extends GraphQLNullableType>(type: T) => new GraphQLNonNull(type);

const SsoProviderType = new GraphQLObjectType({
  name: 'SsoProvider',
  description: 'An OpenID Connect provider the sign-in page offers.',
  fields: {
    name: { type: required(GraphQLString), description: 'What the button calls it (OIDC_NAME, or the setup URL).' },
    signInUrl: {
      type: required(GraphQLString),
      description: 'Where the button sends the browser: a full-page navigation, not a fetch.',
    },
  },
});

const InstanceSetupType = new GraphQLObjectType({
  name: 'InstanceSetup',
  description: 'How a router with no account is set up. Whoever sets it up owns it.',
  fields: {
    needsCode: {
      type: required(GraphQLBoolean),
      description: 'Whether the setup code is needed: SETUP_CODE, or one the server made up. False under OPEN_SETUP.',
    },
    codeIsInLog: {
      type: required(GraphQLBoolean),
      description: 'Whether the code is one the server made up, which is in its boot log. Never the code itself.',
    },
    endsAt: { type: GraphQLDateTime, description: 'When an open setup closes. Null when a code is needed.' },
  },
});

const SignInLinkType = new GraphQLObjectType({
  name: 'SignInLink',
  description: 'A link that signs its holder in once, as the person who made it.',
  fields: {
    token: { type: required(GraphQLString), description: 'Goes in the link: `<router>/auth/link#token=<token>`.' },
    expiresAt: { type: required(GraphQLDateTime) },
  },
});

const AuthConfigType = new GraphQLObjectType({
  name: 'AuthConfig',
  description: 'How people sign in to this router, so the sign-in page offers only that.',
  fields: {
    setup: {
      type: InstanceSetupType,
      description: 'How this router is set up, while it has no account. Null once it has one.',
    },
    ssoProviders: {
      type: required(new GraphQLList(required(SsoProviderType))),
      description: 'The OIDC providers to sign in with (OIDC_ISSUER, and the paired ones). Empty when there is none.',
    },
  },
});

const IssuedSessionType = new GraphQLObjectType({
  name: 'IssuedSession',
  description: 'A session, as the UI keeps it.',
  fields: {
    token: { type: required(GraphQLString), description: 'Sent back as `Authorization: Bearer`.' },
    userId: { type: new GraphQLNonNull(GraphQLUUID) },
  },
});

const RoleType = new GraphQLEnumType({
  name: 'UsersRoleEnum',
  description:
    'What a signed-in person may do. An admin manages servers, settings, providers and people; a user uses what is there.',
  values: { admin: { value: Role.Admin }, user: { value: Role.User } },
});

const UserType = new GraphQLObjectType({
  name: 'User',
  description: "A person who signs in to the router's UI.",
  fields: {
    id: { type: new GraphQLNonNull(GraphQLUUID) },
    email: { type: required(GraphQLString) },
    name: { type: GraphQLString },
    emailVerified: {
      type: required(GraphQLBoolean),
      description: 'Whether the OIDC provider vouched for the address.',
    },
    image: { type: GraphQLString },
    role: { type: required(RoleType), description: 'The first person to sign in is made an admin.' },
    createdAt: { type: required(GraphQLDateTime) },
    updatedAt: { type: required(GraphQLDateTime) },
  },
});

const ApiKeyType = new GraphQLObjectType<ApiKeySummary>({
  name: 'ApiKey',
  description: 'A key a machine caller sends as `x-api-key` or `Authorization: Bearer`. Never the key itself.',
  fields: {
    id: { type: new GraphQLNonNull(GraphQLUUID) },
    name: {
      type: required(GraphQLString),
      description:
        'What the operator called it. A key carried over from the old router token is "Imported router token".',
    },
    start: { type: GraphQLString, description: "The key's first characters, to tell keys apart." },
    createdAt: { type: required(GraphQLDateTime) },
    lastUsedAt: { type: GraphQLDateTime, description: 'When the key last authenticated a request.' },
    expiresAt: { type: GraphQLDateTime, description: 'Null for a key that never expires.' },
    canManage: {
      type: required(GraphQLBoolean),
      description:
        'Whether it may manage servers and workspaces. Counts only while its owner is an admin, or for the ' +
        'key `MCP_ROUTER_API_KEY` sets.',
    },
    ownerEmail: { type: GraphQLString, description: 'Whose it is. Null for one carried over from the router token.' },
    fromEnvironment: {
      type: required(GraphQLBoolean),
      description:
        'Whether `MCP_ROUTER_API_KEY` sets it. Such a key manages servers with no owner, changes with the variable, and ' +
        'cannot be revoked here: unset the variable instead.',
    },
  },
});

const CreatedApiKeyType = new GraphQLObjectType({
  name: 'CreatedApiKey',
  description: 'A key just made. `key` is shown this once: only its hash is kept.',
  fields: {
    key: {
      type: required(GraphQLString),
      description: 'The whole key, to send as `x-api-key: <key>` or `Authorization: Bearer <key>`.',
    },
    apiKey: { type: required(ApiKeyType) },
  },
});

/** The arguments of `createApiKey`. */
interface CreateArgs {
  name: string;
  expiresInDays?: number | null;
  canManage?: boolean | null;
}

/** The arguments of `setUp`. */
interface SetUpArgs {
  email: string;
  code?: string | null;
}

/** The arguments of `spendSignInLink`. */
interface SpendArgs {
  token: string;
}

/** An address to set a router up with. */
const setupEmailSchema = z.string().trim().toLowerCase().pipe(z.email());

/** The arguments of `revokeApiKey`. */
interface RevokeArgs {
  id: string;
}

/**
 * Reads the signed-in person a resolver acts for.
 *
 * @param ctx - The request.
 * @returns Their user id.
 * @throws UNAUTHENTICATED for nobody, FORBIDDEN for an API key. Permissions refuse both first; this is what lets the
 * resolver's types know who it acts for.
 */
function requireOperator(ctx: Context): string {
  if (ctx.caller === null) {
    throw unauthenticated('Sign in first.');
  }
  if (ctx.userId === null || ctx.keyId !== null) {
    throw forbidden(PEOPLE_ONLY);
  }
  return ctx.userId;
}

/**
 * Whose keys the signed-in person may see and revoke.
 *
 * @param ctx - The request.
 * @returns Their access.
 */
function keyAccess(ctx: Context): KeyAccess {
  return { userId: requireOperator(ctx), isAdmin: ctx.role === Role.Admin };
}

/** The arguments of `setUserRole`. */
interface RoleArgs {
  userId: string;
  role: Role;
}

/** The arguments of `deleteUser`. */
interface DeleteUserArgs {
  userId: string;
}

/**
 * The sign-in queries: how to sign in, and who is signed in.
 *
 * @returns The fields, for the Query root.
 */
export function authQueries(): GraphQLFieldConfigMap<unknown, Context> {
  return {
    authConfig: handField<Record<string, never>>({
      type: required(AuthConfigType),
      description: 'How people sign in to this router. Readable signed out, for the sign-in page.',
      resolve: async (_args, ctx) => {
        const { providers } = await ctx.auth.api.listOidcProviders({ headers: ctx.headers });
        const ssoProviders = providers.map(({ providerId, name }) => ({
          name,
          signInUrl: oidcSignInUrl(ctx.auth.options.baseURL, providerId),
        }));
        const isNew = (await isSetUp(ctx.auth)) === false;
        const { needsCode, generatedCode, endsAt } = ctx.auth.setupGate;
        const setup = isNew ? { needsCode, codeIsInLog: generatedCode !== null, endsAt } : null;
        return { setup, ssoProviders };
      },
    }),
    me: handField<Record<string, never>>({
      type: required(UserType),
      description: 'The signed-in user, with their role.',
      resolve: async (_args, ctx) => {
        const userId = requireOperator(ctx);
        const [user] = await ctx.db.select().from(users).where(eq(users.id, userId));
        if (user === undefined) {
          throw notFound('The signed-in user no longer exists.');
        }
        return user;
      },
    }),
    people: handField<Record<string, never>>({
      type: required(new GraphQLList(required(UserType))),
      description: 'Everyone who has an account, oldest first. Only for an admin.',
      resolve: (_args, ctx) => ctx.db.select().from(users).orderBy(asc(users.createdAt), asc(users.id)),
    }),
    apiKeys: handField<Record<string, never>>({
      type: required(new GraphQLList(required(ApiKeyType))),
      description: "The caller's API keys, or everyone's for an admin, newest first. Never the keys themselves.",
      resolve: (_args, ctx) => listKeys(ctx.db, keyAccess(ctx)),
    }),
  };
}

/**
 * The sign-in and key mutations.
 *
 * @returns The fields, for the Mutation root.
 */
export function authMutations(): GraphQLFieldConfigMap<unknown, Context> {
  return {
    setUp: handField<SetUpArgs>({
      type: required(IssuedSessionType),
      description:
        'Sets up a router with no account: makes the first one, an admin, and signs it in. Needs the setup code unless ' +
        'OPEN_SETUP is on. The address is not checked; change it in Settings until a provider vouches for it.',
      args: {
        email: { type: required(GraphQLString) },
        code: { type: GraphQLString, description: 'SETUP_CODE, or the one in the boot log.' },
      },
      resolve: async ({ email, code }, ctx) => {
        throttle(ctx, AuthFlow.SetUp);
        const address = parseOrThrow(setupEmailSchema, email, 'Email');
        const claim = { code: code?.trim() || null, email: address, name: address.split('@')[0] ?? address };
        return claimInstance(ctx.auth, ctx.auth.setupGate, claim);
      },
    }),
    createSignInLink: handField<Record<string, never>>({
      type: required(SignInLinkType),
      description:
        'Makes a link that signs another device in as you, once, for a few minutes. Only from a session. Show it once.',
      resolve: async (_args, ctx) => createSignInLink(ctx.auth, requireOperator(ctx)),
    }),
    spendSignInLink: handField<SpendArgs>({
      type: required(IssuedSessionType),
      description: 'Signs in with a link from another device or the recovery command, and uses it up.',
      args: { token: { type: required(GraphQLString) } },
      resolve: async ({ token }, ctx) => {
        throttle(ctx, AuthFlow.SpendSignInLink);
        const signedIn = await spendSignInLink(ctx.auth, token);
        if (signedIn === null) {
          throw badInput(BAD_LINK);
        }
        return signedIn;
      },
    }),
    createApiKey: handField<CreateArgs>({
      type: required(CreatedApiKeyType),
      description: 'Makes an API key for an agent or MCP client. Its `key` is shown this once. Only from a session.',
      args: {
        name: { type: required(GraphQLString), description: 'What to call it: the agent or client that will hold it.' },
        expiresInDays: { type: GraphQLInt, description: 'Days until it stops working. Left out, it never expires.' },
        canManage: {
          type: GraphQLBoolean,
          description: 'Lets it manage servers and workspaces. Only an admin may ask for it.',
        },
      },
      resolve: async (args, ctx) => {
        const userId = requireOperator(ctx);
        const input = parseOrThrow(
          createApiKeyRequestSchema,
          { ...args, canManage: args.canManage ?? false },
          'API key',
        );
        const grantsBeyondRole = input.canManage && ctx.role !== Role.Admin;
        if (grantsBeyondRole) {
          throw forbidden('Only an admin can make a key that manages servers.');
        }
        return createKey(ctx.db, ctx.auth, { userId, ...input });
      },
    }),
    setUserRole: handField<RoleArgs>({
      type: required(UserType),
      description: 'Gives a person a role. Only for an admin. CONFLICT for demoting the last one.',
      args: { userId: { type: new GraphQLNonNull(GraphQLUUID) }, role: { type: required(RoleType) } },
      resolve: ({ userId, role }, ctx) => setUserRole(ctx.db, userId, role),
    }),
    deleteUser: handField<DeleteUserArgs>({
      type: required(GraphQLBoolean),
      description:
        "Deletes a person's account, with their sessions and API keys. Only for an admin. CONFLICT for the last one. " +
        'Someone a provider still lets in can sign in again and get a new account, so remove them there first.',
      args: { userId: { type: new GraphQLNonNull(GraphQLUUID) } },
      resolve: async ({ userId }, ctx) => {
        await deleteUser(ctx.db, userId);
        return true;
      },
    }),
    revokeApiKey: handField<RevokeArgs>({
      type: required(GraphQLBoolean),
      description:
        'Revokes an API key: it stops working on its next request. Only from a session. CONFLICT for the key ' +
        '`MCP_ROUTER_API_KEY` sets.',
      args: { id: { type: new GraphQLNonNull(GraphQLUUID) } },
      resolve: async (args, ctx) => {
        await revokeKey(ctx.db, args.id, keyAccess(ctx));
        return true;
      },
    }),
  };
}
