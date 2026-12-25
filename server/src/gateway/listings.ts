import {
  type ListedPrompt,
  type ListedResource,
  type ListedResourceTemplate,
  type ListedTool,
  listAllPrompts,
  listAllResources,
  listAllResourceTemplates,
  listAllTools,
} from '@cubicecho/agent-mcp-pool';
import { errorMessage } from '@cubicecho/server-kit/graphql';
import type { ActivityEntry, StoredServer, StoredWorkspace } from '@mcp-router/shared';
import { EndpointKind } from './caller-context.ts';
import { emptyOnMissing } from './capability.ts';
import type { DownstreamClient } from './downstream.ts';
import { type EndpointScope, keyFor, scopeNames } from './endpoint-scope.ts';
import { collectFrom } from './fan-out.ts';
import type { GatewayManager } from './manager.ts';
import { McpMethod } from './mcp-method.ts';
import { enabledMembers, existingMembers, type ServerLookup } from './members.ts';
import { namespacePrompt, namespaceResource, namespaceResourceTemplate, namespaceTool } from './naming.ts';

// What the management doors (/graphql and /admin/mcp) list from a server or a workspace, written once for both.

/**
 * Makes an entry's `name` optional: a server that predates it as a required field leaves it out.
 *
 * @typeParam T - A listed resource or resource template.
 */
type WithOptionalName<T extends { name: string }> = Omit<T, 'name'> & { name?: string };

/** A server's or workspace's resources and resource templates. */
export interface ResourceListing {
  resources: WithOptionalName<ListedResource>[];
  resourceTemplates: WithOptionalName<ListedResourceTemplate>[];
}

/** Which server a listing asks: its id reaches its global instance, its name is for the log. */
export type ListedServer = Pick<StoredServer, 'id' | 'name'>;

/**
 * Lists every tool of one server, draining all pages, and records the count on its status.
 *
 * @param manager - Reaches the server.
 * @param server - The server.
 * @returns The tools.
 */
export async function listServerTools(manager: GatewayManager, server: ListedServer): Promise<ListedTool[]> {
  const tools = await manager.withClient(server.id, listAllTools);
  manager.recordToolCount(server.id, tools.length);
  return tools;
}

/**
 * Lists one server's resources and templates. A server without the capability lists none.
 *
 * @param manager - Reaches the server.
 * @param server - The server.
 * @returns Both lists.
 *
 * @remarks
 * Templates are a supplementary sub-listing: a genuine failure there is logged and lists none, so it never discards a
 * successful resources list.
 */
export async function listServerResources(manager: GatewayManager, server: ListedServer): Promise<ResourceListing> {
  const [resources, templates] = await Promise.all([
    emptyOnMissing(() => manager.withClient(server.id, listAllResources)),
    emptyOnMissing(() => manager.withClient(server.id, listAllResourceTemplates)).catch((cause: unknown) => {
      console.warn(`[gateway] listing resource templates for "${server.name}" failed: ${errorMessage(cause)}`);
      return null;
    }),
  ]);
  return { resources: resources ?? [], resourceTemplates: templates ?? [] };
}

/**
 * Lists one server's prompts. A server without the capability lists none.
 *
 * @param manager - Reaches the server.
 * @param server - The server.
 * @returns The prompts.
 */
export async function listServerPrompts(manager: GatewayManager, server: ListedServer): Promise<ListedPrompt[]> {
  const prompts = await emptyOnMissing(() => manager.withClient(server.id, listAllPrompts));
  return prompts ?? [];
}

/**
 * The scope the /mcp/w/<slug> aggregate serves, taken from the workspace as the caller read it.
 *
 * @param workspace - The workspace.
 * @param servers - Tells which members' servers still exist.
 * @returns Its enabled members, each reaching its own instance in the workspace.
 */
export function workspaceEndpointScope(workspace: StoredWorkspace, servers: ServerLookup): EndpointScope {
  return {
    servers: () => enabledMembers(workspace, servers),
    origin: () => ({ endpoint: EndpointKind.Workspace, workspace: workspace.slug }),
  };
}

/**
 * Fans a listing out over a workspace's enabled members, as the /mcp/w/<slug> aggregate does.
 *
 * @typeParam T - The listed item.
 * @param manager - Reaches each member's workspace instance.
 * @param scope - The workspace's scope.
 * @param slug - The workspace's slug, for the warning line.
 * @param method - The MCP method, as recorded in the activity log.
 * @param list - Lists one member's items.
 * @returns Every member's items; a failing member contributes none.
 */
function collectFromMembers<T>(
  manager: GatewayManager,
  scope: EndpointScope,
  slug: string,
  method: string,
  list: (client: DownstreamClient, name: string) => Promise<T[]>,
): Promise<T[]> {
  return collectFrom(
    scopeNames(scope),
    method,
    {
      withClient: (name, run) => manager.withClient(keyFor(scope, name), run),
      recordActivity: (name, record) => manager.recordActivity(keyFor(scope, name), record),
    },
    list,
    (name) => `member "${name}" of workspace "${slug}"`,
  );
}

/**
 * Lists a workspace's tools, `<server>__`-namespaced as its aggregate shows them.
 *
 * @param manager - Reaches each member's workspace instance.
 * @param servers - Tells which members' servers still exist.
 * @param workspace - The workspace.
 * @returns The tools of every enabled member.
 */
export function listWorkspaceTools(
  manager: GatewayManager,
  servers: ServerLookup,
  workspace: StoredWorkspace,
): Promise<ListedTool[]> {
  const scope = workspaceEndpointScope(workspace, servers);
  return collectFromMembers(manager, scope, workspace.slug, McpMethod.ToolsList, async (client, name) => {
    // Unlike the aggregate's tools/list, a member without tools is skipped by collectFrom and keeps its earlier count.
    const all = await listAllTools(client);
    manager.recordToolCount(keyFor(scope, name), all.length);
    return all.map((tool) => namespaceTool(name, tool));
  });
}

/**
 * Lists a workspace's resources and templates, `<server>__`-namespaced as its aggregate shows them.
 *
 * @param manager - Reaches each member's workspace instance.
 * @param servers - Tells which members' servers still exist.
 * @param workspace - The workspace.
 * @returns Both lists, over every enabled member.
 */
export async function listWorkspaceResources(
  manager: GatewayManager,
  servers: ServerLookup,
  workspace: StoredWorkspace,
): Promise<ResourceListing> {
  const scope = workspaceEndpointScope(workspace, servers);
  const [resources, resourceTemplates] = await Promise.all([
    collectFromMembers(manager, scope, workspace.slug, McpMethod.ResourcesList, async (client, name) => {
      const all = await emptyOnMissing(() => listAllResources(client));
      return (all ?? []).map((resource) => namespaceResource(name, resource));
    }),
    collectFromMembers(manager, scope, workspace.slug, McpMethod.ResourceTemplatesList, async (client, name) => {
      const all = await emptyOnMissing(() => listAllResourceTemplates(client));
      return (all ?? []).map((template) => namespaceResourceTemplate(name, template));
    }),
  ]);
  return { resources, resourceTemplates };
}

/**
 * Lists a workspace's prompts, `<server>__`-namespaced as its aggregate shows them.
 *
 * @param manager - Reaches each member's workspace instance.
 * @param servers - Tells which members' servers still exist.
 * @param workspace - The workspace.
 * @returns The prompts of every enabled member.
 */
export function listWorkspacePrompts(
  manager: GatewayManager,
  servers: ServerLookup,
  workspace: StoredWorkspace,
): Promise<ListedPrompt[]> {
  const scope = workspaceEndpointScope(workspace, servers);
  return collectFromMembers(manager, scope, workspace.slug, McpMethod.PromptsList, async (client, name) => {
    const all = await emptyOnMissing(() => listAllPrompts(client));
    return (all ?? []).map((prompt) => namespacePrompt(name, prompt));
  });
}

/**
 * Merges the activity of every member instance of a workspace, newest first.
 *
 * @param manager - Holds each instance's log.
 * @param servers - Tells which members' servers still exist.
 * @param workspace - The workspace.
 * @returns The entries. Ids are monotonic per process, so a descending id sort orders across members.
 */
export function workspaceActivity(
  manager: GatewayManager,
  servers: ServerLookup,
  workspace: StoredWorkspace,
): ActivityEntry[] {
  return existingMembers(workspace, servers)
    .flatMap(({ key }) => manager.getActivity(key))
    .sort((a, b) => b.id - a.id);
}

/**
 * Empties the activity log of every member instance of a workspace.
 *
 * @param manager - Holds each instance's log.
 * @param servers - Tells which members' servers still exist.
 * @param workspace - The workspace.
 */
export function clearWorkspaceActivity(
  manager: GatewayManager,
  servers: ServerLookup,
  workspace: StoredWorkspace,
): void {
  for (const { key } of existingMembers(workspace, servers)) {
    manager.clearActivity(key);
  }
}
