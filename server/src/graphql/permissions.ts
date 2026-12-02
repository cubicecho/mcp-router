import { ErrorCode } from '@mcp-router/shared';
import { accept, CacheMode, chain, deny, type PermissionsMap, type Rule, rule } from '@vantreeseba/graphql-casl';
import { CALLER_AGENT, CALLER_OPERATOR, type Context } from '../core/context.ts';
import { codedError } from '../core/errors.ts';
import { Role } from '../db/tables/users.ts';
import { readsNoSecrets } from './secrets.ts';

// Who may call what on /graphql and /admin/mcp. The caller comes from the credential (core/context.ts): the operator
// on a session, an agent on an API key, nobody without either.
//
// Managing servers, workspaces and registries is running commands on the host, so it takes `canManage`: an admin's
// session, or a key an admin gave the scope. Workspaces count, because a member's overrides replace a server's arguments.
// Everyone else uses what is there: they read it, without its credentials (secrets.ts), and call the servers' tools. Only
// an admin edits the settings, the people and how people sign in, and only a person manages keys (so a leaked key can't
// mint its successor). Mutations are a whitelist: a generated write a new table adds arrives shut, and so does every bulk
// form (`deleteServers` with no `where` empties the table).

/** What an API key reaching for something only a person may do is told. */
const PEOPLE_ONLY = 'Only a person signed in to the router can do this. An API key cannot.';

/** What someone who is no admin is told. */
const ADMIN_ONLY = 'Only an admin can do this.';
/** What a caller who may not manage servers is told. */
const MANAGERS_ONLY = 'Only an admin can do this, or an API key an admin let manage servers.';

/**
 * Refuses nobody.
 *
 * @param ctx - The request.
 * @returns UNAUTHENTICATED for a request with no live credential, otherwise undefined.
 */
function refuseAnonymous(ctx: Context): Error | undefined {
  return ctx.caller === null ? codedError(ErrorCode.Unauthenticated, 'Sign in first, or send an API key.') : undefined;
}

/** A person signed in to the UI. */
const isOperator = rule(
  (_parent, _args, ctx: Context) =>
    refuseAnonymous(ctx) ?? (ctx.caller === CALLER_OPERATOR ? true : codedError(ErrorCode.Forbidden, PEOPLE_ONLY)),
  { name: 'isOperator', cache: CacheMode.Contextual },
);

/** An admin, signed in. */
const isAdmin = rule(
  (_parent, _args, ctx: Context) =>
    refuseAnonymous(ctx) ?? (ctx.role === Role.Admin ? true : codedError(ErrorCode.Forbidden, ADMIN_ONLY)),
  { name: 'isAdmin', cache: CacheMode.Contextual },
);

/** Whoever may manage servers: an admin, or a key with the scope. */
const isManager = rule(
  (_parent, _args, ctx: Context) =>
    refuseAnonymous(ctx) ?? (ctx.canManage ? true : codedError(ErrorCode.Forbidden, MANAGERS_ONLY)),
  { name: 'isManager', cache: CacheMode.Contextual },
);

/** A person or an API key: anyone with a live credential. */
const isCaller = rule((_parent, _args, ctx: Context) => refuseAnonymous(ctx) ?? true, {
  name: 'isCaller',
  cache: CacheMode.Contextual,
});

/** Anyone but an API key: signing in, and pairing a provider on a router with no accounts yet. The resolvers decide. */
const notAKey = rule(
  (_parent, _args, ctx: Context) => (ctx.caller === CALLER_AGENT ? codedError(ErrorCode.Forbidden, PEOPLE_ONLY) : true),
  { name: 'notAKey', cache: CacheMode.Contextual },
);

/**
 * Builds a rule that always refuses, saying what to call instead.
 *
 * @param message - The refusal.
 * @returns The rule. It answers FORBIDDEN.
 */
function refuse(message: string): Rule {
  return rule(() => codedError(ErrorCode.Forbidden, message), { name: 'refuse' });
}

/**
 * The generated writes a caller may call, for one table: the single-row forms. The plural (bulk) forms stay denied by
 * the Mutation wildcard.
 *
 * @param singular - The table's singular type name in camelCase: `workspace`, `registry`.
 * @param writes - Which single-row writes the table offers.
 * @param allowed - Who may call them.
 * @returns Rules keyed by field name.
 */
function singleRowWrites(
  singular: string,
  writes: ReadonlyArray<'create' | 'update' | 'delete'>,
  allowed: Rule,
): Record<string, Rule> {
  const typeName = `${singular.charAt(0).toUpperCase()}${singular.slice(1)}`;
  return Object.fromEntries(writes.map((write) => [`${write}${typeName}`, allowed]));
}

/** Every write a table generates. */
const ALL_WRITES = ['create', 'update', 'delete'] as const;

/** The reads that reach what servers are run with, directly or through a relation. */
const READS_WITH_SECRETS: Record<string, Rule> = {
  ...Object.fromEntries(
    ['servers', 'server', 'workspaces', 'workspace', 'workspaceMembers', 'workspaceMember'].map((name) => [
      name,
      chain(isCaller, readsNoSecrets),
    ]),
  ),
  // These answer with values of the columns themselves (the largest `url`), so they can't be masked row by row.
  ...Object.fromEntries(
    ['servers', 'workspaces', 'workspaceMembers'].flatMap((name) => [
      [`${name}Aggregate`, isManager],
      [`${name}GroupBy`, isManager],
    ]),
  ),
};

/** The schema's permission map. Applied once, in createSchema, so it guards /graphql and /admin/mcp alike. */
export const permissions: PermissionsMap = {
  '*': accept,
  Query: {
    '*': isCaller,
    // The sign-in page reads these signed out.
    authConfig: notAKey,
    ssoSetup: notAKey,
    me: isOperator,
    apiKeys: isOperator,
    people: isAdmin,
    ...READS_WITH_SECRETS,
    // They answer with session tokens.
    getSession: isOperator,
    listSessions: isOperator,
  },
  // A relation's own arguments filter too.
  Server: { '*': readsNoSecrets },
  Workspace: { '*': readsNoSecrets },
  WorkspaceMember: { '*': readsNoSecrets },
  Mutation: {
    '*': deny,
    ...singleRowWrites('registry', ALL_WRITES, isManager),
    ...singleRowWrites('workspace', ALL_WRITES, isManager),
    ...singleRowWrites('workspaceMember', ALL_WRITES, isManager),
    // The one settings row exists from first boot; it is only ever edited, and only by an admin.
    ...singleRowWrites('setting', ['update'], isAdmin),
    createServer: refuse('A server is added by installing it: call installServer.'),
    installServer: isManager,
    updateServer: isManager,
    deleteServer: isManager,
    restartServer: isManager,
    clearServerActivity: isManager,
    startServerOAuth: isManager,
    checkServerOAuth: isManager,
    signOutServerOAuth: isManager,
    saveWorkspace: isManager,
    clearWorkspaceActivity: isManager,
    reloadConfig: isManager,
    callServerTool: isCaller,
    readServerResource: isCaller,
    getServerPrompt: isCaller,
    callWorkspaceTool: isCaller,
    readWorkspaceResource: isCaller,
    getWorkspacePrompt: isCaller,
    setLanServerDismissed: isManager,
    // Signing in.
    verifyOidcSignIn: notAKey,
    setUp: notAKey,
    spendSignInLink: notAKey,
    createSignInLink: isOperator,
    changeEmail: isOperator,
    // mayChangeSignIn decides who: the admin, or anyone while there are no accounts.
    pairSso: notAKey,
    unpairSso: notAKey,
    // A person's own sessions.
    signOut: isOperator,
    revokeSession: isOperator,
    revokeSessions: isOperator,
    revokeOtherSessions: isOperator,
    // From a session only, so a leaked key can't mint its successor or revoke the others.
    createApiKey: isOperator,
    revokeApiKey: isOperator,
    setUserRole: isAdmin,
  },
};
