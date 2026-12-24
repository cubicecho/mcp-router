import type { TypedDocumentNode } from '@graphql-typed-document-node/core';
import {
  apiErrorSchema,
  ErrorCode,
  HttpStatus,
  type PromptGetRequest,
  type RegistryServerEntry,
  type ResourceReadRequest,
  registryServerEntrySchema,
  type ServerConfig,
  type ServerSource,
  type ServerTransport,
  serverConfigSchema,
  type ToolCallRequest,
  type WorkspaceMember,
  workspaceMemberSchema,
} from '@mcp-router/shared';
import { type DocumentNode, print } from 'graphql';
import { graphql } from '@/__generated__/gql';
import type {
  ActivityEntryFieldsFragment,
  ApiKeyFieldsFragment,
  AuthConfigQuery,
  CreateApiKeyMutation,
  CreateSignInLinkMutation,
  EditServerInput,
  InstallServerInput,
  LanDiscoveryFieldsFragment,
  McpPromptFieldsFragment,
  McpPromptMessagesFieldsFragment,
  McpResourceContentsFieldsFragment,
  McpResourceListingFieldsFragment,
  McpToolFieldsFragment,
  McpToolResultFieldsFragment,
  MeQuery,
  PeopleQuery,
  ReloadConfigMutation,
  RouterStatusFieldsFragment,
  SaveWorkspaceInput,
  ServerRowFieldsFragment,
  ServerRuntimeFieldsFragment,
  SsoSetupFieldsFragment,
  StartServerOAuthMutation,
  UpdateSettingInput,
  UsersRoleEnum,
  WorkspaceFieldsFragment,
} from '@/__generated__/graphql';
import { ServerRuntimeState } from '@/__generated__/graphql';
import { PAGE_DEFAULTS } from './defaults.ts';
import { forgetSession, sessionToken } from './session.ts';

// The UI's one client: every read and write goes through /graphql with a typed document.

/** Where the UI sends its GraphQL operations; Vite proxies it to the server in development. */
const GRAPHQL_ENDPOINT = '/graphql';

/** A failed request: the HTTP status, and the server's code and detail when it sent them. */
export class ApiRequestError extends Error {
  /** HTTP status of the answer. A refused GraphQL operation answers 200 and carries its reason in `code`. */
  readonly status: number;
  /** Undefined when the answer said no code (a proxy's own error page, a masked GraphQL error). */
  readonly code?: ErrorCode;
  /** The longer explanation, when the server sent one. */
  readonly detail?: string;

  /**
   * Builds the error from a failed answer.
   *
   * @param status - HTTP status of the answer.
   * @param message - What the server said, or the status text when it said nothing.
   * @param [reason] - The server's `code` and `detail`; omit when it sent neither.
   */
  constructor(status: number, message: string, reason: { code?: ErrorCode; detail?: string } = {}) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.code = reason.code;
    this.detail = reason.detail;
  }
}

/** The codes of a request the caller got wrong, which asking again will not fix. */
const CALLER_ERROR_CODES: ReadonlySet<string> = new Set([
  ErrorCode.BadUserInput,
  ErrorCode.Unauthenticated,
  ErrorCode.Forbidden,
  ErrorCode.NotFound,
  ErrorCode.Conflict,
  ErrorCode.QueryTooComplex,
]);

/**
 * Whether a failure is one a retry would only repeat.
 *
 * @param error - What a request threw.
 * @returns true for a 4xx answer, or an error coded as the caller's mistake.
 */
export function isCallerError(error: unknown): boolean {
  const isFromTheApi = error instanceof ApiRequestError;
  if (isFromTheApi === false) {
    return false;
  }
  const isClientStatus = error.status >= HttpStatus.BadRequest && error.status < HttpStatus.InternalServerError;
  const isCallerCode = error.code !== undefined && CALLER_ERROR_CODES.has(error.code);
  return isClientStatus || isCallerCode;
}

/** The `code` values the UI knows, for reading one out of an answer. */
const KNOWN_CODES: ReadonlySet<string> = new Set(Object.values(ErrorCode));

/**
 * Reads an error code the server sent.
 *
 * @param value - The answer's `code` or `extensions.code`.
 * @returns The code, or undefined when it is not one the UI knows.
 */
function codeOf(value: unknown): ErrorCode | undefined {
  return isKnownCode(value) ? value : undefined;
}

/**
 * Tells whether a value is an error code the UI knows.
 *
 * @param value - Any value from an answer.
 * @returns true when it is one of {@link ErrorCode}'s values.
 */
function isKnownCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && KNOWN_CODES.has(value);
}

/**
 * Sends a request with the session as a bearer token and hands back the response once it is known to have succeeded.
 *
 * @param path - Same-origin path.
 * @param init - Method and JSON body.
 * @returns The 2xx response, body unread. Throws `ApiRequestError` on any other status.
 *
 * @remarks
 * A 401 drops the session before it throws, which sends the UI to sign-in.
 */
async function send(path: string, init: { method: 'GET' | 'POST'; body?: unknown }): Promise<Response> {
  const headers: Record<string, string> = {};
  const token = sessionToken();
  if (token !== null) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (init.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const response = await fetch(path, {
    method: init.method,
    headers,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  if (response.status === HttpStatus.Unauthorized) {
    forgetSession();
  }
  const requestFailed = response.ok === false;
  if (requestFailed) {
    const envelope = apiErrorSchema.safeParse(await response.json().catch(() => undefined));
    const statusMessage = response.statusText || `Request failed (${response.status})`;
    throw new ApiRequestError(response.status, envelope.data?.error || statusMessage, {
      code: envelope.data?.code,
      detail: envelope.data?.detail,
    });
  }
  return response;
}

/** One error of a GraphQL answer, as far as the UI reads it. */
interface GraphQLErrorBody {
  message: string;
  extensions?: { code?: unknown; detail?: unknown };
}

/** A GraphQL answer. */
interface GraphQLAnswer<TResult> {
  data?: TResult | null;
  errors?: GraphQLErrorBody[];
}

/**
 * Finds the name of the one operation a document holds.
 *
 * @param document - A document from codegen.
 * @returns Its operation's name; sent beside the query so logs and the story mocks can tell operations apart.
 */
function operationNameOf(document: DocumentNode): string | undefined {
  const operation = document.definitions.find((definition) => definition.kind === 'OperationDefinition');
  return operation?.kind === 'OperationDefinition' ? operation.name?.value : undefined;
}

/**
 * Sends one GraphQL operation, typed by its document.
 *
 * @typeParam TResult - What the operation answers.
 * @typeParam TVariables - What it takes.
 * @param document - The operation, from codegen.
 * @param variables - Its variables.
 * @returns The answer's `data`.
 *
 * @remarks
 * Throws `ApiRequestError` with the first error's message, `extensions.code` and `extensions.detail`. An
 * UNAUTHENTICATED error drops the session, as a 401 does.
 */
async function request<TResult, TVariables>(
  document: TypedDocumentNode<TResult, TVariables>,
  variables: TVariables,
): Promise<TResult> {
  const operationName = operationNameOf(document);
  const response = await send(GRAPHQL_ENDPOINT, {
    method: 'POST',
    body: { query: print(document), variables, operationName },
  });
  const answer: GraphQLAnswer<TResult> = await response.json();
  const [first] = answer.errors ?? [];
  if (first !== undefined) {
    const code = codeOf(first.extensions?.code);
    if (code === ErrorCode.Unauthenticated) {
      forgetSession();
    }
    const detail = typeof first.extensions?.detail === 'string' ? first.extensions.detail : undefined;
    throw new ApiRequestError(response.status, first.message, { code, detail });
  }
  if (answer.data === undefined || answer.data === null) {
    throw new ApiRequestError(response.status, `${operationName ?? 'The request'} answered with no data`);
  }
  return answer.data;
}

/**
 * Drops an object's nulls, so a nullable column reads as the absent field the shared config schemas expect.
 *
 * @param row - A row as GraphQL answered it.
 * @returns The row without its null fields.
 */
function withoutNulls(row: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null));
}

graphql(`
  fragment RouterStatusFields on RouterStatus {
    version
    uptimeSeconds
    serverCount
    runningCount
    idleTimeoutMs
    instanceId
    mcpOpen
    openMcp
    lanAdvertise
    lanDiscovery
  }

  fragment ServerRowFields on Server {
    id
    name
    displayName
    description
    enabled
    source
    transport
    env
    envMeta
    idleTimeoutMs
    callTimeoutMs
    isolation
    forwardCaller
    forwardHeaders
    discovered
  }

  fragment ServerRuntimeFields on ServerRuntime {
    serverId
    name
    state
    pid
    startedAt
    lastError
    toolCount
    callCount
    lastCalledAt
    oauth {
      signedIn
      expiresAt
      refreshable
      clientId
      hasClientSecret
    }
  }

  fragment WorkspaceFields on Workspace {
    id
    name
    slug
    enabled
    description
  }

  fragment WorkspaceMemberFields on WorkspaceMember {
    id
    workspaceId
    serverId
    enabled
    env
    args
    headers
    url
    forwardCaller
    forwardHeaders
    server {
      name
    }
  }

  fragment McpToolFields on McpTool {
    name
    title
    description
    inputSchema
    outputSchema
    annotations
  }

  fragment McpResourceListingFields on McpResourceListing {
    resources {
      uri
      name
      title
      description
      mimeType
    }
    resourceTemplates {
      uriTemplate
      name
      title
      description
      mimeType
    }
  }

  fragment McpPromptFields on McpPrompt {
    name
    title
    description
    arguments {
      name
      description
      required
    }
  }

  fragment McpToolResultFields on McpToolResult {
    content
    structuredContent
    isError
  }

  fragment McpResourceContentsFields on McpResourceContents {
    contents
  }

  fragment McpPromptMessagesFields on McpPromptMessages {
    description
    messages
  }

  fragment ActivityEntryFields on ActivityEntry {
    id
    at
    via
    method
    target
    ok
    durationMs
    params
    result
    error
  }

  fragment LanDiscoveryFields on LanDiscovery {
    enabled
    servers {
      key
      name
      title
      version
      host
      url
      requiredHeaders
      needsCredentials
      suggestedName
      state
      serverName
    }
  }
`);

/** The router's own status. */
export type RouterStatus = RouterStatusFieldsFragment;
/** A server's live state, as `serverRuntimes` answers it. */
export type ServerRuntime = ServerRuntimeFieldsFragment;
/** One tool a server or workspace offers. */
export type McpTool = McpToolFieldsFragment;
/** A server's or workspace's resources and resource templates. */
export type McpResourceListing = McpResourceListingFieldsFragment;
/** One resource a server offers. */
export type McpResource = McpResourceListing['resources'][number];
/** One resource template a server offers. */
export type McpResourceTemplate = McpResourceListing['resourceTemplates'][number];
/** One prompt a server or workspace offers. */
export type McpPrompt = McpPromptFieldsFragment;
/** What a tool call answered; `isError` marks a tool that reported its own failure. */
export type ToolCallResult = McpToolResultFieldsFragment;
/** What reading a resource answered. */
export type ResourceReadResult = McpResourceContentsFieldsFragment;
/** What getting a prompt answered. */
export type PromptGetResult = McpPromptMessagesFieldsFragment;
/** One recorded proxied call. */
export type ActivityEntry = ActivityEntryFieldsFragment;
/** The servers found on the local network. */
export type LanDiscovery = LanDiscoveryFieldsFragment;
/** A server another host on the local network advertises. */
export type LanServer = LanDiscovery['servers'][number];
/** Where to send the operator to sign a remote server in. */
export type OAuthStartResult = StartServerOAuthMutation['startServerOAuth'];
/** What a config reload found. */
export type ReloadOutcome = ReloadConfigMutation['reloadConfig'];

/** A server's stored config, its JSON columns read through the shared config schema. */
export interface ServerRecord {
  /** The row's id; workspaces name their members by it. */
  id: string;
  config: ServerConfig;
}

/** An installed server: its stored config and its live state. */
export type InstalledServer = ServerRecord & Omit<ServerRuntime, 'name' | 'serverId'>;

/**
 * Reads a server row's config.
 *
 * @param row - The row as GraphQL answered it.
 * @returns Its id and config. Throws when a JSON column does not match the shared config schema.
 */
function serverRecordOf(row: ServerRowFieldsFragment): ServerRecord {
  const { id, ...columns } = row;
  return { id, config: serverConfigSchema.parse(withoutNulls(columns)) };
}

/** A server the gateway has not reported on yet: what its runtime reads as until it does. */
const UNREPORTED_RUNTIME: Omit<ServerRuntime, 'name' | 'serverId'> = {
  state: ServerRuntimeState.Stopped,
  pid: null,
  startedAt: null,
  lastError: null,
  toolCount: null,
  callCount: null,
  lastCalledAt: null,
  oauth: null,
};

/**
 * Pairs a server row with its live state.
 *
 * @param row - The server's row.
 * @param runtimes - Every server's live state.
 * @returns The installed server; stopped when the gateway has not reported on it.
 */
function installedServerOf(row: ServerRowFieldsFragment, runtimes: ServerRuntime[]): InstalledServer {
  const {
    name: _name,
    serverId: _serverId,
    ...runtime
  } = runtimes.find((candidate) => candidate.serverId === row.id) ?? {
    name: row.name,
    serverId: row.id,
    ...UNREPORTED_RUNTIME,
  };
  return { ...serverRecordOf(row), ...runtime };
}

/** One server in a workspace: its overrides, and the id of the server it is. */
export type WorkspaceMemberView = WorkspaceMember & { serverId: string };

/** A workspace: its row, its members by server name, and the path it is served at. */
export type WorkspaceView = WorkspaceFieldsFragment & {
  /** Endpoint path of the workspace aggregate, e.g. "/mcp/w/my-workspace". */
  path: string;
  members: Record<string, WorkspaceMemberView>;
};

/** A workspace member as GraphQL answers it. */
type WorkspaceMemberRow = {
  workspaceId: string;
  serverId: string;
  server: { name: string } | null;
} & Record<string, unknown>;

/**
 * Reads a workspace and its members.
 *
 * @param row - The workspace's row.
 * @param members - Its member rows; rows of other workspaces are skipped.
 * @returns The workspace, its members keyed by server name and read through the shared member schema.
 */
function workspaceViewOf(row: WorkspaceFieldsFragment, members: WorkspaceMemberRow[]): WorkspaceView {
  const byName: Record<string, WorkspaceMemberView> = {};
  for (const member of members) {
    const isOtherWorkspaces = member.workspaceId !== row.id;
    if (isOtherWorkspaces || member.server === null) {
      continue;
    }
    const { id: _id, workspaceId: _workspaceId, server, serverId, ...overrides } = member;
    byName[server.name] = { ...workspaceMemberSchema.parse(withoutNulls(overrides)), serverId };
  }
  return { ...row, path: `/mcp/w/${row.slug}`, members: byName };
}

/**
 * Builds the member list `saveWorkspace` takes from members keyed by server name.
 *
 * @param members - Each member's overrides and server id.
 * @returns One input per member.
 */
export function memberInputs(members: Record<string, WorkspaceMemberView>): WorkspaceSave['members'] {
  return Object.values(members).map(
    ({ serverId, enabled, env, args, headers, url, forwardCaller, forwardHeaders }) => ({
      serverId,
      enabled,
      ...(env === undefined ? {} : { env }),
      ...(args === undefined ? {} : { args }),
      ...(headers === undefined ? {} : { headers }),
      ...(url === undefined ? {} : { url }),
      ...(forwardCaller === undefined ? {} : { forwardCaller }),
      ...(forwardHeaders === undefined ? {} : { forwardHeaders }),
    }),
  );
}

const RouterStatusQueryDocument = graphql(`
  query RouterStatus {
    routerStatus {
      ...RouterStatusFields
    }
  }
`);

/**
 * Reads the router's own status.
 *
 * @returns Version, uptime, server counts, and whether auth is on.
 */
export async function getStatus(): Promise<RouterStatus> {
  return (await request(RouterStatusQueryDocument, {})).routerStatus;
}

const ServersQueryDocument = graphql(`
  query Servers($limit: Int) {
    servers(limit: $limit, orderBy: { name: { direction: asc, priority: 0 } }) {
      ...ServerRowFields
    }
    serverRuntimes(limit: $limit) {
      ...ServerRuntimeFields
    }
  }
`);

/**
 * Lists every installed server.
 *
 * @returns Each server's config and live state, by name.
 */
export async function listServers(): Promise<InstalledServer[]> {
  const { servers, serverRuntimes } = await request(ServersQueryDocument, { limit: PAGE_DEFAULTS.serversPerPage });
  return servers.map((row) => installedServerOf(row, serverRuntimes));
}

const ServerQueryDocument = graphql(`
  query Server($name: String!, $limit: Int) {
    server(where: { name: { eq: $name } }) {
      ...ServerRowFields
    }
    serverRuntimes(limit: $limit) {
      ...ServerRuntimeFields
    }
  }
`);

/**
 * Reads one server.
 *
 * @param id - The server's id.
 * @returns Its config and live state, or null when there is no such server.
 */
export async function getServer(name: string): Promise<InstalledServer | null> {
  const { server, serverRuntimes } = await request(ServerQueryDocument, { name, limit: PAGE_DEFAULTS.serversPerPage });
  return server === null ? null : installedServerOf(server, serverRuntimes);
}

/** What the install form sends: the generated input, with its JSON fields held to the shared config shapes. */
export type InstallInput = InstallServerInput & {
  source: ServerSource;
  transport?: ServerTransport | null;
  env?: Record<string, string> | null;
};

const InstallServerMutationDocument = graphql(`
  mutation InstallServer($input: InstallServerInput!) {
    installServer(input: $input) {
      ...ServerRowFields
    }
  }
`);

/**
 * Installs a server.
 *
 * @param input - What to install and how to configure it.
 * @returns The new server's config.
 */
export async function installServer(input: InstallInput): Promise<ServerRecord> {
  return serverRecordOf((await request(InstallServerMutationDocument, { input })).installServer);
}

/** What the edit form sends: the generated input, with its JSON fields held to the shared config shapes. */
export type EditServerChanges = EditServerInput & {
  env?: Record<string, string> | null;
  transport?: ServerTransport | null;
};

const UpdateServerMutationDocument = graphql(`
  mutation UpdateServer($id: UUID!, $input: EditServerInput!) {
    updateServer(id: $id, input: $input) {
      ...ServerRowFields
    }
  }
`);

/**
 * Changes a server's config.
 *
 * @param id - The server's id.
 * @param input - Only the fields to change.
 * @returns The server's config after the change.
 */
export async function updateServer(id: string, input: EditServerChanges): Promise<ServerRecord> {
  return serverRecordOf((await request(UpdateServerMutationDocument, { id, input })).updateServer);
}

const DeleteServerMutationDocument = graphql(`
  mutation DeleteServer($id: UUID!) {
    deleteServer(id: $id) {
      id
    }
  }
`);

/**
 * Uninstalls a server.
 *
 * @param id - The server's id.
 */
export async function deleteServer(id: string): Promise<void> {
  await request(DeleteServerMutationDocument, { id });
}

const RestartServerMutationDocument = graphql(`
  mutation RestartServer($id: UUID!) {
    restartServer(id: $id) {
      ...ServerRuntimeFields
    }
  }
`);

/**
 * Restarts a server.
 *
 * @param id - The server's id.
 * @returns The server's live state after the restart.
 */
export async function restartServer(id: string): Promise<ServerRuntime> {
  return (await request(RestartServerMutationDocument, { id })).restartServer;
}

const CheckServerOAuthMutationDocument = graphql(`
  mutation CheckServerOAuth($id: UUID!) {
    checkServerOAuth(id: $id) {
      ...ServerRuntimeFields
    }
  }
`);

/**
 * Asks a remote server whether it wants a sign-in.
 *
 * @param id - The server's id.
 * @returns Its live state; `NEEDS_AUTH` when it asked for a login.
 */
export async function checkServerOAuth(id: string): Promise<ServerRuntime> {
  return (await request(CheckServerOAuthMutationDocument, { id })).checkServerOAuth;
}

const StartServerOAuthMutationDocument = graphql(`
  mutation StartServerOAuth($id: UUID!, $origin: String!) {
    startServerOAuth(id: $id, origin: $origin) {
      authorizationUrl
      signedIn
    }
  }
`);

/**
 * Starts a remote server's sign-in.
 *
 * @param id - The server's id.
 * @param origin - This window's origin, which the sign-in window reports back to.
 * @returns The login page to open, or `signedIn` when none is needed.
 */
export async function startServerOAuth(id: string, origin: string): Promise<OAuthStartResult> {
  return (await request(StartServerOAuthMutationDocument, { id, origin })).startServerOAuth;
}

const SignOutServerOAuthMutationDocument = graphql(`
  mutation SignOutServerOAuth($id: UUID!) {
    signOutServerOAuth(id: $id) {
      ...ServerRuntimeFields
    }
  }
`);

/**
 * Signs a remote server out.
 *
 * @param id - The server's id.
 * @returns Its live state after the sign-out.
 */
export async function signOutServerOAuth(id: string): Promise<ServerRuntime> {
  return (await request(SignOutServerOAuthMutationDocument, { id })).signOutServerOAuth;
}

/** The `kind` of a capability scope that is one server. */
export const SCOPE_SERVER = 'server' as const;
/** The `kind` of a capability scope that is a workspace aggregate. */
export const SCOPE_WORKSPACE = 'workspace' as const;

/**
 * Whose capability surface (tools, resources, prompts, activity, test calls) a call is about.
 *
 * @remarks
 * A single server and a workspace answer the same shapes, so one set of functions, hooks and components serves both.
 */
export type CapabilityScope =
  | { kind: typeof SCOPE_SERVER; id: string; name: string }
  | { kind: typeof SCOPE_WORKSPACE; id: string; slug: string };

const ServerToolsQueryDocument = graphql(`
  query ServerTools($id: UUID!, $limit: Int) {
    serverTools(id: $id, limit: $limit) {
      ...McpToolFields
    }
  }
`);

const WorkspaceToolsQueryDocument = graphql(`
  query WorkspaceTools($id: UUID!, $limit: Int) {
    workspaceTools(id: $id, limit: $limit) {
      ...McpToolFields
    }
  }
`);

/**
 * Lists a scope's tools.
 *
 * @param scope - The server or workspace; listing may spawn its downstream server(s).
 * @returns The tools.
 */
export async function getTools(scope: CapabilityScope): Promise<{ tools: McpTool[] }> {
  const limit = PAGE_DEFAULTS.capabilitiesPerPage;
  const tools =
    scope.kind === SCOPE_SERVER
      ? (await request(ServerToolsQueryDocument, { id: scope.id, limit })).serverTools
      : (await request(WorkspaceToolsQueryDocument, { id: scope.id, limit })).workspaceTools;
  return { tools };
}

const ServerResourcesQueryDocument = graphql(`
  query ServerResources($id: UUID!, $limit: Int) {
    serverResources(id: $id, limit: $limit) {
      ...McpResourceListingFields
    }
  }
`);

const WorkspaceResourcesQueryDocument = graphql(`
  query WorkspaceResources($id: UUID!, $limit: Int) {
    workspaceResources(id: $id, limit: $limit) {
      ...McpResourceListingFields
    }
  }
`);

/**
 * Lists a scope's resources.
 *
 * @param scope - The server or workspace; listing may spawn its downstream server(s).
 * @returns The resources and resource templates.
 */
export async function getResources(scope: CapabilityScope): Promise<McpResourceListing> {
  const limit = PAGE_DEFAULTS.capabilitiesPerPage;
  return scope.kind === SCOPE_SERVER
    ? (await request(ServerResourcesQueryDocument, { id: scope.id, limit })).serverResources
    : (await request(WorkspaceResourcesQueryDocument, { id: scope.id, limit })).workspaceResources;
}

const ServerPromptsQueryDocument = graphql(`
  query ServerPrompts($id: UUID!, $limit: Int) {
    serverPrompts(id: $id, limit: $limit) {
      ...McpPromptFields
    }
  }
`);

const WorkspacePromptsQueryDocument = graphql(`
  query WorkspacePrompts($id: UUID!, $limit: Int) {
    workspacePrompts(id: $id, limit: $limit) {
      ...McpPromptFields
    }
  }
`);

/**
 * Lists a scope's prompts.
 *
 * @param scope - The server or workspace; listing may spawn its downstream server(s).
 * @returns The prompts.
 */
export async function getPrompts(scope: CapabilityScope): Promise<{ prompts: McpPrompt[] }> {
  const limit = PAGE_DEFAULTS.capabilitiesPerPage;
  const prompts =
    scope.kind === SCOPE_SERVER
      ? (await request(ServerPromptsQueryDocument, { id: scope.id, limit })).serverPrompts
      : (await request(WorkspacePromptsQueryDocument, { id: scope.id, limit })).workspacePrompts;
  return { prompts };
}

const CallServerToolMutationDocument = graphql(`
  mutation CallServerTool($id: UUID!, $tool: String!, $arguments: JSON) {
    callServerTool(id: $id, tool: $tool, arguments: $arguments) {
      ...McpToolResultFields
    }
  }
`);

const CallWorkspaceToolMutationDocument = graphql(`
  mutation CallWorkspaceTool($id: UUID!, $tool: String!, $arguments: JSON) {
    callWorkspaceTool(id: $id, tool: $tool, arguments: $arguments) {
      ...McpToolResultFields
    }
  }
`);

/**
 * Calls one tool, recorded in the scope's activity.
 *
 * @param scope - The server or workspace that serves it; a workspace's tool is named `<server>__<tool>`.
 * @param call - The tool and its arguments.
 * @returns The tool's result; `isError` marks a tool that reported its own failure.
 */
export async function callTool(scope: CapabilityScope, call: ToolCallRequest): Promise<ToolCallResult> {
  const variables = { tool: call.name, arguments: call.arguments };
  return scope.kind === SCOPE_SERVER
    ? (await request(CallServerToolMutationDocument, { id: scope.id, ...variables })).callServerTool
    : (await request(CallWorkspaceToolMutationDocument, { id: scope.id, ...variables })).callWorkspaceTool;
}

const ReadServerResourceMutationDocument = graphql(`
  mutation ReadServerResource($id: UUID!, $uri: String!) {
    readServerResource(id: $id, uri: $uri) {
      ...McpResourceContentsFields
    }
  }
`);

const ReadWorkspaceResourceMutationDocument = graphql(`
  mutation ReadWorkspaceResource($id: UUID!, $uri: String!) {
    readWorkspaceResource(id: $id, uri: $uri) {
      ...McpResourceContentsFields
    }
  }
`);

/**
 * Reads one resource, recorded in the scope's activity.
 *
 * @param scope - The server or workspace that serves it.
 * @param read - Which resource: a listed URI, or one expanded from a template.
 * @returns The resource's contents.
 */
export async function readResource(scope: CapabilityScope, read: ResourceReadRequest): Promise<ResourceReadResult> {
  return scope.kind === SCOPE_SERVER
    ? (await request(ReadServerResourceMutationDocument, { id: scope.id, uri: read.uri })).readServerResource
    : (await request(ReadWorkspaceResourceMutationDocument, { id: scope.id, uri: read.uri })).readWorkspaceResource;
}

const GetServerPromptMutationDocument = graphql(`
  mutation GetServerPrompt($id: UUID!, $prompt: String!, $arguments: JSON) {
    getServerPrompt(id: $id, prompt: $prompt, arguments: $arguments) {
      ...McpPromptMessagesFields
    }
  }
`);

const GetWorkspacePromptMutationDocument = graphql(`
  mutation GetWorkspacePrompt($id: UUID!, $prompt: String!, $arguments: JSON) {
    getWorkspacePrompt(id: $id, prompt: $prompt, arguments: $arguments) {
      ...McpPromptMessagesFields
    }
  }
`);

/**
 * Renders one prompt, recorded in the scope's activity.
 *
 * @param scope - The server or workspace that serves it.
 * @param get - The prompt and its string arguments.
 * @returns The prompt's messages.
 */
export async function getPrompt(scope: CapabilityScope, get: PromptGetRequest): Promise<PromptGetResult> {
  const variables = { prompt: get.name, arguments: get.arguments };
  return scope.kind === SCOPE_SERVER
    ? (await request(GetServerPromptMutationDocument, { id: scope.id, ...variables })).getServerPrompt
    : (await request(GetWorkspacePromptMutationDocument, { id: scope.id, ...variables })).getWorkspacePrompt;
}

const ServerActivityQueryDocument = graphql(`
  query ServerActivity($id: UUID!, $limit: Int) {
    serverActivity(id: $id, limit: $limit) {
      ...ActivityEntryFields
    }
  }
`);

const WorkspaceActivityQueryDocument = graphql(`
  query WorkspaceActivity($id: UUID!, $limit: Int) {
    workspaceActivity(id: $id, limit: $limit) {
      ...ActivityEntryFields
    }
  }
`);

/**
 * Reads a scope's proxied-call log.
 *
 * @param scope - The server or workspace.
 * @returns The recorded calls.
 */
export async function getActivity(scope: CapabilityScope): Promise<{ entries: ActivityEntry[] }> {
  const limit = PAGE_DEFAULTS.activityPerPage;
  const entries =
    scope.kind === SCOPE_SERVER
      ? (await request(ServerActivityQueryDocument, { id: scope.id, limit })).serverActivity
      : (await request(WorkspaceActivityQueryDocument, { id: scope.id, limit })).workspaceActivity;
  return { entries };
}

const ClearServerActivityMutationDocument = graphql(`
  mutation ClearServerActivity($id: UUID!) {
    clearServerActivity(id: $id)
  }
`);

const ClearWorkspaceActivityMutationDocument = graphql(`
  mutation ClearWorkspaceActivity($id: UUID!) {
    clearWorkspaceActivity(id: $id)
  }
`);

/**
 * Empties a scope's proxied-call log.
 *
 * @param scope - The server or workspace.
 */
export async function clearActivity(scope: CapabilityScope): Promise<void> {
  if (scope.kind === SCOPE_SERVER) {
    await request(ClearServerActivityMutationDocument, { id: scope.id });
    return;
  }
  await request(ClearWorkspaceActivityMutationDocument, { id: scope.id });
}

const RegistriesQueryDocument = graphql(`
  query Registries($limit: Int) {
    registries(limit: $limit, orderBy: { name: { direction: asc, priority: 0 } }) {
      id
      name
      url
    }
  }
`);

/** A configured registry. */
export interface RegistryView {
  id: string;
  name: string;
  url: string;
}

/**
 * Lists the configured registries.
 *
 * @returns Each registry's name and URL.
 */
export async function listRegistries(): Promise<RegistryView[]> {
  return (await request(RegistriesQueryDocument, { limit: PAGE_DEFAULTS.registriesPerPage })).registries;
}

const CreateRegistryMutationDocument = graphql(`
  mutation CreateRegistry($name: String!, $url: String!) {
    createRegistry(values: { name: $name, url: $url }) {
      id
      name
      url
    }
  }
`);

/**
 * Adds a registry.
 *
 * @param registry - Its name and URL.
 * @returns The registry as saved.
 */
export async function createRegistry(registry: { name: string; url: string }): Promise<RegistryView> {
  return (await request(CreateRegistryMutationDocument, registry)).createRegistry;
}

const DeleteRegistryMutationDocument = graphql(`
  mutation DeleteRegistry($id: UUID!) {
    deleteRegistry(where: { id: { eq: $id } }) {
      id
    }
  }
`);

/**
 * Removes a registry.
 *
 * @param id - The registry's id.
 */
export async function deleteRegistry(id: string): Promise<void> {
  await request(DeleteRegistryMutationDocument, { id });
}

const RegistryServersQueryDocument = graphql(`
  query RegistryServers($registry: String!, $search: String, $cursor: String, $limit: Int) {
    registryServers(registry: $registry, search: $search, cursor: $cursor, limit: $limit) {
      servers
      nextCursor
    }
  }
`);

/** One page of a registry search. */
export interface RegistryPage {
  /** The entries, read through the shared registry schema. */
  servers: RegistryServerEntry[];
  /** Pass it back for the next page; null on the last. */
  nextCursor: string | null;
}

/**
 * Searches one registry's servers.
 *
 * @param registry - The registry's name.
 * @param [params] - Search text, page cursor and page size; an empty one is left out.
 * @returns One page of entries.
 */
export async function searchRegistryServers(
  registry: string,
  params: { search?: string; cursor?: string; limit?: number } = {},
): Promise<RegistryPage> {
  const { registryServers } = await request(RegistryServersQueryDocument, {
    registry,
    search: params.search || null,
    cursor: params.cursor || null,
    limit: params.limit ?? null,
  });
  return {
    servers: registryServers.servers.map((entry) => registryServerEntrySchema.parse(entry)),
    nextCursor: registryServers.nextCursor,
  };
}

const WorkspacesQueryDocument = graphql(`
  query Workspaces($limit: Int, $memberLimit: Int) {
    workspaces(limit: $limit, orderBy: { name: { direction: asc, priority: 0 } }) {
      ...WorkspaceFields
    }
    workspaceMembers(limit: $memberLimit) {
      ...WorkspaceMemberFields
    }
  }
`);

/**
 * Lists every workspace.
 *
 * @returns Each workspace with its members and endpoint path.
 */
export async function listWorkspaces(): Promise<WorkspaceView[]> {
  const { workspaces, workspaceMembers } = await request(WorkspacesQueryDocument, {
    limit: PAGE_DEFAULTS.workspacesPerPage,
    memberLimit: PAGE_DEFAULTS.workspaceMembersPerPage,
  });
  return workspaces.map((row) => workspaceViewOf(row, workspaceMembers));
}

const WorkspaceQueryDocument = graphql(`
  query Workspace($slug: String!, $memberLimit: Int) {
    workspace(where: { slug: { eq: $slug } }) {
      ...WorkspaceFields
      members(limit: $memberLimit) {
        ...WorkspaceMemberFields
      }
    }
  }
`);

/**
 * Reads one workspace.
 *
 * @param slug - The workspace's slug.
 * @returns It with its members and endpoint path, or null when there is no such workspace.
 */
export async function getWorkspace(slug: string): Promise<WorkspaceView | null> {
  const { workspace } = await request(WorkspaceQueryDocument, {
    slug,
    memberLimit: PAGE_DEFAULTS.workspaceMembersPerPage,
  });
  if (workspace === null) {
    return null;
  }
  const { members, ...row } = workspace;
  return workspaceViewOf(row, members);
}

const SaveWorkspaceMutationDocument = graphql(`
  mutation SaveWorkspace($input: SaveWorkspaceInput!, $memberLimit: Int) {
    saveWorkspace(input: $input) {
      ...WorkspaceFields
      members(limit: $memberLimit) {
        ...WorkspaceMemberFields
      }
    }
  }
`);

/** What saving a workspace sends: the generated input, with each member's JSON overrides held to the shared shape. */
export type WorkspaceSave = Omit<SaveWorkspaceInput, 'members'> & {
  members: Array<SaveWorkspaceInput['members'][number] & Pick<WorkspaceMember, 'env' | 'headers'>>;
};

/**
 * Builds the save that writes a workspace back as it is, for a change to one part of it.
 *
 * @param workspace - The workspace as read.
 * @returns The input that replaces it with itself; spread a change over it.
 */
export function workspaceSaveOf(workspace: WorkspaceView): WorkspaceSave {
  const { id, name, slug, enabled, description, members } = workspace;
  return { id, name, slug, enabled, description, members: memberInputs(members) };
}

/**
 * Creates a workspace, or replaces one (with `id`), with its whole member list.
 *
 * @param input - The workspace and every member it keeps.
 * @returns The workspace as saved.
 */
export async function saveWorkspace(input: WorkspaceSave): Promise<WorkspaceView> {
  const { saveWorkspace: saved } = await request(SaveWorkspaceMutationDocument, {
    input,
    memberLimit: PAGE_DEFAULTS.workspaceMembersPerPage,
  });
  const { members, ...row } = saved;
  return workspaceViewOf(row, members);
}

const DeleteWorkspaceMutationDocument = graphql(`
  mutation DeleteWorkspace($id: UUID!) {
    deleteWorkspace(where: { id: { eq: $id } }) {
      id
    }
  }
`);

/**
 * Deletes a workspace.
 *
 * @param id - The workspace's id.
 */
export async function deleteWorkspace(id: string): Promise<void> {
  await request(DeleteWorkspaceMutationDocument, { id });
}

/** The settings the UI edits. */
export type SettingsChanges = Pick<UpdateSettingInput, 'idleTimeoutMs' | 'openMcp' | 'lanAdvertise' | 'lanDiscovery'>;

const UpdateSettingMutationDocument = graphql(`
  mutation UpdateSetting($set: UpdateSettingInput!) {
    updateSetting(set: $set, where: { id: { eq: 1 } }) {
      idleTimeoutMs
      openMcp
      lanAdvertise
      lanDiscovery
    }
  }
`);

/** The editable settings as they stand after a change. */
export interface SavedSettings {
  idleTimeoutMs: number;
  openMcp: boolean;
  lanAdvertise: boolean;
  lanDiscovery: boolean;
}

/**
 * Changes router settings.
 *
 * @param set - Only the settings to change.
 * @returns The settings after the change.
 */
export async function updateSettings(set: SettingsChanges): Promise<SavedSettings> {
  const { updateSetting } = await request(UpdateSettingMutationDocument, { set });
  if (updateSetting === null) {
    throw new ApiRequestError(HttpStatus.Ok, 'The router has no settings to change', { code: ErrorCode.NotFound });
  }
  return updateSetting;
}

const ReloadConfigMutationDocument = graphql(`
  mutation ReloadConfig {
    reloadConfig {
      reloaded
      serverCount
    }
  }
`);

/**
 * Makes the router re-read its stored config.
 *
 * @returns Whether it reloaded, and the server count afterwards.
 */
export async function reloadConfig(): Promise<ReloadOutcome> {
  return (await request(ReloadConfigMutationDocument, {})).reloadConfig;
}

const LanServersQueryDocument = graphql(`
  query LanServers($limit: Int) {
    lanServers(limit: $limit) {
      ...LanDiscoveryFields
    }
  }
`);

/**
 * Lists the servers found on the local network.
 *
 * @returns Whether the router is watching, and each found server with whether it is available, added or dismissed.
 */
export async function getDiscovery(): Promise<LanDiscovery> {
  return (await request(LanServersQueryDocument, { limit: PAGE_DEFAULTS.lanServersPerPage })).lanServers;
}

const SetLanServerDismissedMutationDocument = graphql(`
  mutation SetLanServerDismissed($key: String!, $dismissed: Boolean!, $limit: Int) {
    setLanServerDismissed(key: $key, dismissed: $dismissed, limit: $limit) {
      ...LanDiscoveryFields
    }
  }
`);

/**
 * Hides a found server, or offers it again.
 *
 * @param change - Its discovery key, and whether it is dismissed.
 * @returns The found servers afterwards.
 */
export async function setDismissed(change: { key: string; dismissed: boolean }): Promise<LanDiscovery> {
  return (await request(SetLanServerDismissedMutationDocument, { ...change, limit: PAGE_DEFAULTS.lanServersPerPage }))
    .setLanServerDismissed;
}

// Sign-in and API keys. The sign-in operations are answered signed out; the rest are the operator's.

graphql(`
  fragment SsoSetupFields on SsoSetup {
    providers {
      providerId
      name
      source
      issuer
      redirectUri
    }
    canPair
    maxProviders
    envRedirectUri
  }

  fragment ApiKeyFields on ApiKey {
    id
    name
    start
    createdAt
    lastUsedAt
    expiresAt
    canManage
    ownerEmail
    fromEnvironment
  }
`);

/** How the sign-in page may sign someone in: whether it is set up yet, the providers, and whether pairing is allowed. */
export type AuthConfig = AuthConfigQuery;

/** How sign-in through an OIDC provider is set up, and whether the operator may change it. */
export type SsoSetup = SsoSetupFieldsFragment;

/** An API key, without its secret. */
export type ApiKey = ApiKeyFieldsFragment;

/** An API key as it is made, with its secret: the only time the secret is seen. */
export type CreatedApiKey = CreateApiKeyMutation['createApiKey'];

const AuthConfigQueryDocument = graphql(`
  query AuthConfig {
    authConfig {
      setup {
        needsCode
        codeIsInLog
        endsAt
      }
      ssoProviders {
        name
        signInUrl
      }
    }
    ssoSetup {
      canPair
    }
  }
`);

/**
 * Reads how the sign-in page may sign someone in. Answered signed out.
 *
 * @returns The trusted-network flag, the providers to offer, and whether one may be paired.
 */
export async function getAuthConfig(): Promise<AuthConfig> {
  return request(AuthConfigQueryDocument, {});
}

const SetUpMutationDocument = graphql(`
  mutation SetUp($email: String!, $code: String) {
    setUp(email: $email, code: $code) {
      token
      userId
    }
  }
`);

/**
 * Sets up a router with no account: makes the first one, its admin, and signs it in.
 *
 * @param email - Its address.
 * @param code - The setup code, or null under OPEN_SETUP.
 * @returns The session token to keep.
 */
export async function setUp(email: string, code: string | null): Promise<string> {
  return (await request(SetUpMutationDocument, { email, code })).setUp.token;
}

const CreateSignInLinkMutationDocument = graphql(`
  mutation CreateSignInLink {
    createSignInLink {
      token
      expiresAt
    }
  }
`);

/** A link's token, which signs another device in once. */
export type SignInLink = CreateSignInLinkMutation['createSignInLink'];

/**
 * Makes a link that signs another device in as the signed-in person, once.
 *
 * @returns Its token and when it stops working.
 */
export async function createSignInLink(): Promise<SignInLink> {
  return (await request(CreateSignInLinkMutationDocument, {})).createSignInLink;
}

const SpendSignInLinkMutationDocument = graphql(`
  mutation SpendSignInLink($token: String!) {
    spendSignInLink(token: $token) {
      token
      userId
    }
  }
`);

/**
 * Signs in with a link, and uses it up.
 *
 * @param token - From the link's address.
 * @returns The session token to keep.
 */
export async function spendSignInLink(token: string): Promise<string> {
  return (await request(SpendSignInLinkMutationDocument, { token })).spendSignInLink.token;
}

const ChangeEmailMutationDocument = graphql(`
  mutation ChangeEmail($newEmail: String!) {
    changeEmail(newEmail: $newEmail) {
      status
    }
  }
`);

/**
 * Changes the signed-in person's address, while nothing has verified it.
 *
 * @param newEmail - The new address.
 */
export async function changeEmail(newEmail: string): Promise<void> {
  await request(ChangeEmailMutationDocument, { newEmail });
}

const VerifyOidcSignInMutationDocument = graphql(`
  mutation VerifyOidcSignIn($token: String!) {
    verifyOidcSignIn(token: $token) {
      token
      userId
    }
  }
`);

/**
 * Spends the one-time token a provider sign-in came back with, for a session.
 *
 * @param token - The one-time token from the callback's URL.
 * @returns The session token to keep.
 */
export async function verifyOidcSignIn(token: string): Promise<string> {
  return (await request(VerifyOidcSignInMutationDocument, { token })).verifyOidcSignIn.token;
}

const MeQueryDocument = graphql(`
  query Me {
    me {
      id
      name
      email
      role
    }
  }
`);

const PeopleQueryDocument = graphql(`
  query People {
    people {
      id
      name
      email
      role
    }
  }
`);

/** Someone who has an account. */
export type Person = PeopleQuery['people'][number];

/**
 * Lists everyone who has an account. Only for an admin.
 *
 * @returns The people, oldest first.
 */
export async function listPeople(): Promise<Person[]> {
  return (await request(PeopleQueryDocument, {})).people;
}

const SetUserRoleMutationDocument = graphql(`
  mutation SetUserRole($userId: UUID!, $role: UsersRoleEnum!) {
    setUserRole(userId: $userId, role: $role) {
      id
      role
    }
  }
`);

/**
 * Gives a person a role. Only for an admin.
 *
 * @param userId - The person.
 * @param role - Their new role.
 */
export async function setUserRole(userId: string, role: UsersRoleEnum): Promise<void> {
  await request(SetUserRoleMutationDocument, { userId, role });
}

/** Who the UI is signed in as. */
export type Viewer = MeQuery['me'];

/**
 * Reads who the UI is signed in as.
 *
 * @returns The signed-in user.
 */
export async function getMe(): Promise<Viewer> {
  return (await request(MeQueryDocument, {})).me;
}

const SignOutMutationDocument = graphql(`
  mutation SignOut {
    signOut {
      success
    }
  }
`);

/**
 * Ends the session on the server.
 *
 * @returns Nothing; the caller forgets the token whatever the server said.
 */
export async function signOut(): Promise<void> {
  await request(SignOutMutationDocument, {});
}

const SsoSetupQueryDocument = graphql(`
  query SsoSetup {
    ssoSetup {
      ...SsoSetupFields
    }
  }
`);

/**
 * Reads how sign-in through an OIDC provider is set up.
 *
 * @returns The providers, whether they may be changed, and the redirect URI to register by hand.
 */
export async function getSsoSetup(): Promise<SsoSetup> {
  return (await request(SsoSetupQueryDocument, {})).ssoSetup;
}

const PairSsoMutationDocument = graphql(`
  mutation PairSso($setupUrl: String!, $setupCode: String) {
    pairSso(setupUrl: $setupUrl, setupCode: $setupCode) {
      ...SsoSetupFields
    }
  }
`);

/**
 * Pairs the router with the provider a setup URL names.
 *
 * @param setupUrl - The URL the provider gave, trimmed.
 * @param [setupCode] - On a router with no account, the setup code.
 * @returns How sign-in is set up afterwards.
 */
export async function pairSso(setupUrl: string, setupCode: string | null = null): Promise<SsoSetup> {
  return (await request(PairSsoMutationDocument, { setupUrl, setupCode })).pairSso;
}

const UnpairSsoMutationDocument = graphql(`
  mutation UnpairSso($providerId: String!) {
    unpairSso(providerId: $providerId) {
      ...SsoSetupFields
    }
  }
`);

/**
 * Disconnects a paired provider, so the sign-in page stops offering it.
 *
 * @param providerId - The provider.
 * @returns How sign-in is set up afterwards.
 */
export async function unpairSso(providerId: string): Promise<SsoSetup> {
  return (await request(UnpairSsoMutationDocument, { providerId })).unpairSso;
}

const ApiKeysQueryDocument = graphql(`
  query ApiKeys {
    apiKeys {
      ...ApiKeyFields
    }
  }
`);

/**
 * Lists the operator's API keys.
 *
 * @returns Every key, without its secret.
 */
export async function listApiKeys(): Promise<ApiKey[]> {
  return (await request(ApiKeysQueryDocument, {})).apiKeys;
}

const CreateApiKeyMutationDocument = graphql(`
  mutation CreateApiKey($name: String!, $expiresInDays: Int, $canManage: Boolean) {
    createApiKey(name: $name, expiresInDays: $expiresInDays, canManage: $canManage) {
      apiKey {
        ...ApiKeyFields
      }
      key
    }
  }
`);

/** What a new API key is made with. */
export interface CreateApiKeyInput {
  /** What the key is called, trimmed. */
  name: string;
  /** Days until it stops working; null or left out, it never expires. */
  expiresInDays?: number | null;
  /** Whether it may manage servers, workspaces and registries. Only an admin may ask for it. */
  canManage?: boolean;
}

/**
 * Makes an API key.
 *
 * @param input - Its name, and how many days it lasts.
 * @returns The key, with its secret.
 */
export async function createApiKey(input: CreateApiKeyInput): Promise<CreatedApiKey> {
  const { name, expiresInDays = null, canManage = false } = input;
  return (await request(CreateApiKeyMutationDocument, { name, expiresInDays, canManage })).createApiKey;
}

const RevokeApiKeyMutationDocument = graphql(`
  mutation RevokeApiKey($id: UUID!) {
    revokeApiKey(id: $id)
  }
`);

/**
 * Revokes an API key, so a client sending it is refused.
 *
 * @param id - The key's id.
 * @returns Nothing.
 */
export async function revokeApiKey(id: string): Promise<void> {
  await request(RevokeApiKeyMutationDocument, { id });
}
