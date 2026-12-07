import { CallVia, type StoredWorkspace, workspaceFileSchema } from '@mcp-router/shared';
import { type McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ListResourceTemplatesRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ActivityRecord } from '../activity-log.ts';
import { workspaceInstanceKey } from '../instance-key.ts';
import {
  clearWorkspaceActivity,
  listServerPrompts,
  listServerResources,
  listServerTools,
  listWorkspacePrompts,
  listWorkspaceResources,
  listWorkspaceTools,
  workspaceActivity,
} from '../listings.ts';
import { McpMethod } from '../mcp-method.ts';
import { type GatewayHarness, startGateway } from './fixtures/gateway-harness.ts';
import { storedWorkspace, testId } from './fixtures/ids.ts';

/**
 * Gives a server one tool.
 *
 * @param name - The tool's name.
 * @returns The definer.
 */
const withTool =
  (name: string) =>
  (server: McpServer): void => {
    server.tool(name, 'Does nothing.', {}, () => ({ content: [] }));
  };

/**
 * Gives a server one static resource and one resource template.
 *
 * @param server - The server to define on.
 */
const withResources = (server: McpServer): void => {
  server.resource('note', 'note://a', async (uri) => ({ contents: [{ uri: uri.href, text: 'a' }] }));
  server.resource('item', new ResourceTemplate('item://{id}', { list: undefined }), async (uri) => ({
    contents: [{ uri: uri.href, text: 'item' }],
  }));
};

/**
 * Gives a server one prompt.
 *
 * @param server - The server to define on.
 */
const withPrompt = (server: McpServer): void => {
  server.prompt('greet', 'Says hello.', () => ({ messages: [] }));
};

/**
 * Builds the Acme workspace.
 *
 * @param members - The members, by server name.
 * @returns The parsed workspace, with the ids the store would give it and its members' servers.
 */
const acme = (members: Record<string, unknown>): StoredWorkspace =>
  storedWorkspace(workspaceFileSchema.parse({ name: 'Acme', slug: 'acme', members }));

/**
 * Names the instance a member of Acme runs as.
 *
 * @param name - The member's server name.
 * @returns Its workspace instance's key.
 */
const inAcme = (name: string): string => workspaceInstanceKey(acme({}).id, testId(name));

/** Server `a`, as a listing asks for it. */
const serverA = { id: testId('a'), name: 'a' };

let gateway: GatewayHarness | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  await gateway?.close();
  gateway = undefined;
});

describe('server listings', () => {
  it("lists a server's tools and records the count on its status", async () => {
    gateway = await startGateway({ a: withTool('ping') });

    const tools = await listServerTools(gateway.manager, serverA);

    expect(tools.map((tool) => tool.name)).toEqual(['ping']);
    expect(gateway.manager.status(testId('a'))?.toolCount).toBe(1);
  });

  it('rejects a tool listing from a server without tools (B6: the other listings list none)', async () => {
    gateway = await startGateway({ a: withPrompt });

    await expect(listServerTools(gateway.manager, serverA)).rejects.toThrow(/Method not found/i);
  });

  it("lists a server's resources and resource templates", async () => {
    gateway = await startGateway({ a: withResources });

    const listing = await listServerResources(gateway.manager, serverA);

    expect(listing.resources.map((resource) => resource.uri)).toEqual(['note://a']);
    expect(listing.resourceTemplates.map((template) => template.uriTemplate)).toEqual(['item://{id}']);
  });

  it('keeps the resources when the template listing fails, and logs why', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    gateway = await startGateway({
      a: (server) => {
        withResources(server);
        server.server.setRequestHandler(ListResourceTemplatesRequestSchema, () => {
          throw new Error('templates broke');
        });
      },
    });

    const listing = await listServerResources(gateway.manager, serverA);

    expect(listing.resources.map((resource) => resource.uri)).toEqual(['note://a']);
    expect(listing.resourceTemplates).toEqual([]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('templates broke'));
  });

  it('lists no resources or prompts from a server without them', async () => {
    gateway = await startGateway({ a: withTool('ping') });

    await expect(listServerResources(gateway.manager, serverA)).resolves.toEqual({
      resources: [],
      resourceTemplates: [],
    });
    await expect(listServerPrompts(gateway.manager, serverA)).resolves.toEqual([]);
  });

  it("lists a server's prompts", async () => {
    gateway = await startGateway({ a: withPrompt });

    const prompts = await listServerPrompts(gateway.manager, serverA);

    expect(prompts.map((prompt) => prompt.name)).toEqual(['greet']);
  });
});

describe('workspace listings', () => {
  it("lists the enabled members' tools, namespaced, counted on each workspace instance", async () => {
    const workspace = acme({ b: {}, a: {}, off: { enabled: false }, ghost: {} });
    gateway = await startGateway({ a: withTool('one'), b: withTool('two'), off: withTool('three') }, [workspace]);

    const tools = await listWorkspaceTools(gateway.manager, gateway.servers, workspace);

    expect(tools.map((tool) => tool.name)).toEqual(['a__one', 'b__two']);
    expect(gateway.manager.status(inAcme('a'))?.toolCount).toBe(1);
    expect(gateway.manager.status(testId('a'))?.toolCount).toBeUndefined();
  });

  it("leaves a member's earlier tool count when it turns out to have no tools (B6: the aggregate clears it)", async () => {
    const workspace = acme({ a: {} });
    gateway = await startGateway({ a: withPrompt }, [workspace]);
    const key = inAcme('a');
    gateway.manager.recordToolCount(key, 5);

    const tools = await listWorkspaceTools(gateway.manager, gateway.servers, workspace);

    expect(tools).toEqual([]);
    expect(gateway.manager.status(key)?.toolCount).toBe(5);
  });

  it('skips a member that will not connect, recording the failure on its workspace instance', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const workspace = acme({ a: {}, dead: {} });
    gateway = await startGateway({ a: withTool('one'), dead: null }, [workspace]);

    const tools = await listWorkspaceTools(gateway.manager, gateway.servers, workspace);

    expect(tools.map((tool) => tool.name)).toEqual(['a__one']);
    expect(gateway.manager.getActivity(inAcme('dead'))).toEqual([
      expect.objectContaining({ method: McpMethod.ToolsList, ok: false }),
    ]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('member "dead" of workspace "acme"'));
  });

  it("lists the members' resources and templates with namespaced URIs and names", async () => {
    const workspace = acme({ a: {} });
    gateway = await startGateway({ a: withResources }, [workspace]);

    const listing = await listWorkspaceResources(gateway.manager, gateway.servers, workspace);

    expect(listing.resources).toEqual([expect.objectContaining({ uri: 'a__note://a', name: 'a__note' })]);
    expect(listing.resourceTemplates).toEqual([
      expect.objectContaining({ uriTemplate: 'a__item://{id}', name: 'a__item' }),
    ]);
  });

  it("lists the members' prompts namespaced, and none from a member without prompts", async () => {
    const workspace = acme({ a: {}, b: {} });
    gateway = await startGateway({ a: withPrompt, b: withTool('one') }, [workspace]);

    const prompts = await listWorkspacePrompts(gateway.manager, gateway.servers, workspace);

    expect(prompts.map((prompt) => prompt.name)).toEqual(['a__greet']);
  });
});

describe('workspace activity', () => {
  it('merges every existing member, disabled ones included, newest first, and clears them all', async () => {
    const workspace = acme({ a: {}, off: { enabled: false }, ghost: {} });
    gateway = await startGateway({ a: withTool('one'), off: withTool('two') }, [workspace]);
    const entry: ActivityRecord = {
      at: '2026-01-01T00:00:00.000Z',
      via: CallVia.Ui,
      method: McpMethod.ToolsCall,
      ok: true,
      durationMs: 1,
    };
    gateway.manager.recordActivity(inAcme('a'), { ...entry, target: 'first' });
    gateway.manager.recordActivity(inAcme('off'), { ...entry, target: 'second' });
    gateway.manager.recordActivity(testId('a'), { ...entry, target: 'global' });

    expect(workspaceActivity(gateway.manager, gateway.servers, workspace).map((row) => row.target)).toEqual([
      'second',
      'first',
    ]);

    clearWorkspaceActivity(gateway.manager, gateway.servers, workspace);

    expect(workspaceActivity(gateway.manager, gateway.servers, workspace)).toEqual([]);
    expect(gateway.manager.getActivity(testId('a'))).toHaveLength(1);
  });
});
