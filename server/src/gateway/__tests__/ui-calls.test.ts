import type { McpServer } from '@cubicecho/mcp-host';
import { CallVia, ErrorCode, type StoredWorkspace, workspaceFileSchema } from '@mcp-router/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { requestCaller } from '../../core/request-caller.ts';
import { EndpointKind, type RequestSource } from '../caller-context.ts';
import { workspaceInstanceKey } from '../instance-key.ts';
import { McpMethod } from '../mcp-method.ts';
import { NameKind } from '../naming.ts';
import { callUiTool, getUiPrompt, locateInWorkspace, locateOnServer, readUiResource } from '../ui-calls.ts';
import { type GatewayHarness, remoteConfig, startGateway, UNREACHABLE_URL } from './fixtures/gateway-harness.ts';
import { storedWorkspace, testId } from './fixtures/ids.ts';

/**
 * Gives a server a tool that echoes its arguments, a resource and a prompt.
 *
 * @param server - The server to define on.
 */
const surfaces = (server: McpServer): void => {
  server.registerTool('echo', { description: 'Echoes.' }, () => ({ content: [{ type: 'text', text: 'echoed' }] }));
  server.registerResource('note', 'note://a', {}, async (uri) => ({ contents: [{ uri: uri.href, text: 'hello' }] }));
  server.registerPrompt('greet', { description: 'Says hello.' }, () => ({
    messages: [{ role: 'user', content: { type: 'text', text: 'hello' } }],
  }));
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

/** A call from nobody, with no headers. Who is named to the server is tested in `caller-forwarding.test.ts`. */
const NOBODY: RequestSource = { caller: requestCaller(undefined), headers: {} };

let gateway: GatewayHarness | undefined;

afterEach(async () => {
  await gateway?.close();
  gateway = undefined;
});

describe('locateOnServer', () => {
  it('places every call on the server, under the name as given', () => {
    expect(locateOnServer(testId('a'))(NameKind.Tool, 'b__echo')).toEqual({
      key: testId('a'),
      target: 'b__echo',
      origin: { endpoint: EndpointKind.Ui },
    });
  });
});

describe('locateInWorkspace', () => {
  const known = ['a', 'off'].map((name) => remoteConfig(name, UNREACHABLE_URL));
  const servers = { getServer: (id: string) => known.find((server) => server.id === id) };

  it("places a prefixed name on that member's workspace instance, with the prefix removed", () => {
    const locate = locateInWorkspace(acme({ a: {} }), servers);

    expect(locate(NameKind.Resource, 'a__note://a')).toEqual({
      key: inAcme('a'),
      target: 'note://a',
      origin: { endpoint: EndpointKind.Ui, workspace: 'acme' },
    });
  });

  it('refuses a name whose prefix is no enabled member, as bad input naming what was asked for', () => {
    const locate = locateInWorkspace(acme({ a: {}, off: { enabled: false } }), servers);

    for (const requested of ['off__echo', 'echo', 'a__']) {
      expect(() => locate(NameKind.Tool, requested)).toThrow(
        expect.objectContaining({
          code: ErrorCode.BadUserInput,
          message: expect.stringContaining(`tool "${requested}"`),
        }),
      );
    }
  });
});

describe('try-it calls', () => {
  it("calls a member's tool on its workspace instance and records it there as a UI call", async () => {
    const workspace = acme({ a: {} });
    gateway = await startGateway({ a: surfaces }, [workspace]);
    const request = { name: 'a__echo', arguments: { msg: 'hi' } };

    const result = await callUiTool(gateway.manager, locateInWorkspace(workspace, gateway.servers), request, NOBODY);

    expect(result.content).toEqual([{ type: 'text', text: 'echoed' }]);
    expect(gateway.manager.getActivity(inAcme('a'))).toEqual([
      expect.objectContaining({
        via: CallVia.Ui,
        method: McpMethod.ToolsCall,
        target: 'echo',
        params: request,
        ok: true,
      }),
    ]);
    expect(gateway.manager.getActivity(testId('a'))).toEqual([]);
  });

  it("reads a server's resource and renders its prompt", async () => {
    gateway = await startGateway({ a: surfaces });
    const locate = locateOnServer(testId('a'));

    const read = await readUiResource(gateway.manager, locate, { uri: 'note://a' }, NOBODY);
    const prompt = await getUiPrompt(gateway.manager, locate, { name: 'greet', arguments: {} }, NOBODY);

    expect(read.contents).toEqual([{ uri: 'note://a', text: 'hello' }]);
    expect(prompt.messages).toHaveLength(1);
    expect(gateway.manager.getActivity(testId('a')).map((entry) => entry.method)).toEqual([
      McpMethod.PromptsGet,
      McpMethod.ResourcesRead,
    ]);
  });

  it('turns a downstream failure into UPSTREAM_FAILED naming what was asked for, and records it', async () => {
    gateway = await startGateway({ a: surfaces });

    await expect(
      readUiResource(gateway.manager, locateOnServer(testId('a')), { uri: 'note://missing' }, NOBODY),
    ).rejects.toMatchObject({
      code: ErrorCode.UpstreamFailed,
      message: 'Resource "note://missing" failed to read',
    });
    expect(gateway.manager.getActivity(testId('a'))).toEqual([
      expect.objectContaining({ method: McpMethod.ResourcesRead, target: 'note://missing', ok: false }),
    ]);
  });

  it("passes the manager's own refusal through with its code, and records it", async () => {
    gateway = await startGateway({ a: surfaces });
    await gateway.manager.reconcile([remoteConfig('a', UNREACHABLE_URL, { enabled: false })]);

    await expect(
      callUiTool(gateway.manager, locateOnServer(testId('a')), { name: 'echo', arguments: {} }, NOBODY),
    ).rejects.toMatchObject({
      code: ErrorCode.NotFound,
      message: expect.stringContaining('Server "a" is disabled'),
    });
    expect(gateway.manager.getActivity(testId('a'))).toEqual([expect.objectContaining({ target: 'echo', ok: false })]);
  });
});
