import type { CallToolResult, McpServer } from '@cubicecho/mcp-host';
import { BOTH_ERAS, type Client } from '@cubicecho/mcp-host/testing';
import {
  ISOLATION_HANDLE,
  ISOLATION_SHARED,
  type IsolationSettings,
  type StoredServer,
  settingsFileSchema,
} from '@mcp-router/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerAggregate } from '../aggregate-proxy.ts';
import { EndpointKind } from '../caller-context.ts';
import { PROXY_CAPABILITIES } from '../capability.ts';
import { registerDirect } from '../direct-proxy.ts';
import { McpEndpoint } from '../endpoint.ts';
import { type EndpointScope, scopedDeps } from '../endpoint-scope.ts';
import { HandleError, HandleLedger } from '../handles.ts';
import { workspaceInstanceKey } from '../instance-key.ts';
import { GatewayManager } from '../manager.ts';
import { CLOSE_SESSION_TOOL, OPEN_SESSION_TOOL, SESSION_HANDLE_ARG, withSessionTools } from '../session-handles.ts';
import type { UpstreamSession } from '../upstream.ts';
import { remoteConfig } from './fixtures/gateway-harness.ts';
import { storedWorkspace, testId } from './fixtures/ids.ts';
import { serveStateful } from './fixtures/stateful-server.ts';

const settings = settingsFileSchema.parse({});
const ALICE = 'key:alice';
const BOB = 'key:bob';
/** The instance key of the server `browser`. */
const BROWSER = testId('browser');

/** What each test opened, closed after it. */
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

/**
 * Starts a stateful remote server and a manager over it, named `browser`.
 *
 * @param [extra] - Config fields for the server; `isolation: 'handle'` unless they say otherwise.
 * @param [isolation] - Handle settings for the manager.
 * @returns The manager, the remote, and the server's config.
 */
async function startBrowser(extra: Record<string, unknown> = {}, isolation: Partial<IsolationSettings> = {}) {
  const remote = await serveStateful();
  const manager = new GatewayManager(() => settings, undefined, isolation);
  const config = remoteConfig('browser', remote.url, { isolation: ISOLATION_HANDLE, ...extra });
  await manager.reconcile([config]);
  cleanups.push(async () => {
    await manager.stopAll();
    await remote.close();
  });
  return { manager, remote, config };
}

/**
 * Reads the text of a tool result.
 *
 * @param result - The result.
 * @returns Its first content block's text.
 */
function textOf(result: unknown): string {
  const [first] = (result as CallToolResult).content;
  return first?.type === 'text' ? first.text : '';
}

/**
 * Calls a tool on a handle's instance through the manager.
 *
 * @param manager - The manager.
 * @param handle - The handle.
 * @param name - The tool.
 * @param [args] - Its arguments.
 * @param [owner] - Who calls.
 * @returns The result's text.
 */
async function callOn(
  manager: GatewayManager,
  handle: string,
  name: string,
  args: Record<string, unknown> = {},
  owner = ALICE,
): Promise<string> {
  const result = await manager.withHandle(BROWSER, handle, owner, (client) =>
    client.callTool({ name, arguments: args }),
  );
  return textOf(result);
}

describe('HandleLedger', () => {
  it('opens opaque handles and resolves each to an instance of its own', () => {
    const ledger = new HandleLedger(() => {});
    cleanups.push(async () => {
      ledger.clear();
    });
    const first = ledger.open('base', ALICE);
    const second = ledger.open('base', ALICE);

    expect(first).toMatch(/^ses_[\w-]{32}$/);
    expect(ledger.resolve('base', first, ALICE)).toBe(`base:h:${first}`);
    expect(ledger.resolve('base', second, ALICE)).not.toBe(ledger.resolve('base', first, ALICE));
  });

  it("refuses another caller's handle, another instance's, and a closed one, all the same way", () => {
    const ledger = new HandleLedger(() => {});
    cleanups.push(async () => {
      ledger.clear();
    });
    const handle = ledger.open('base', ALICE);

    expect(() => ledger.resolve('base', handle, BOB)).toThrow(HandleError);
    expect(() => ledger.resolve('other', handle, ALICE)).toThrow(HandleError);
    ledger.close('base', handle, ALICE);
    expect(() => ledger.resolve('base', handle, ALICE)).toThrow(/Unknown or expired session_handle/);
  });

  it('refuses a handle past the cap on one instance, and counts each instance apart', () => {
    const ledger = new HandleLedger(() => {}, { maxHandlesPerInstance: 1 });
    cleanups.push(async () => {
      ledger.clear();
    });
    ledger.open('base', ALICE);

    expect(() => ledger.open('base', ALICE)).toThrow(/Too many sessions/);
    expect(ledger.open('other', ALICE)).toMatch(/^ses_/);
  });

  it('forgets a handle left unused past the idle timeout, and tells whoever runs its instance', async () => {
    const expired: string[] = [];
    const ledger = new HandleLedger((key) => expired.push(key), { handleIdleTimeoutMs: 20 });
    cleanups.push(async () => {
      ledger.clear();
    });
    const handle = ledger.open('base', ALICE);

    await expect.poll(() => expired).toEqual([`base:h:${handle}`]);
    expect(() => ledger.resolve('base', handle, ALICE)).toThrow(HandleError);
  });
});

describe('withSessionTools', () => {
  const tool = { name: 'navigate', inputSchema: { type: 'object' as const, properties: { url: { type: 'string' } } } };

  it('adds the session tools, and a required handle argument to every downstream tool', () => {
    const listed = withSessionTools('browser', [tool]);

    expect(listed.map(({ name }) => name)).toEqual([OPEN_SESSION_TOOL, CLOSE_SESSION_TOOL, 'navigate']);
    expect(listed[2]?.inputSchema).toMatchObject({
      properties: { url: { type: 'string' }, [SESSION_HANDLE_ARG]: { type: 'string' } },
      required: [SESSION_HANDLE_ARG],
    });
  });

  it('refuses a downstream that already uses one of its names, rather than hiding a tool', () => {
    const clashing = { ...tool, inputSchema: { type: 'object' as const, properties: { [SESSION_HANDLE_ARG]: {} } } };

    expect(() => withSessionTools('browser', [{ ...tool, name: OPEN_SESSION_TOOL }])).toThrow(/can't be isolated/);
    expect(() => withSessionTools('browser', [clashing])).toThrow(/"navigate"/);
  });
});

describe('GatewayManager session handles', () => {
  it('gives each handle a downstream session of its own, and keeps it across calls', async () => {
    const { manager, remote } = await startBrowser();
    const first = await manager.openHandle(BROWSER, ALICE);
    const second = await manager.openHandle(BROWSER, ALICE);

    await callOn(manager, first, 'remember', { value: 'one' });
    await callOn(manager, second, 'remember', { value: 'two' });

    expect(await callOn(manager, first, 'recall')).toBe('one');
    expect(await callOn(manager, second, 'recall')).toBe('two');
    expect(remote.openSessions()).toBe(2);
  });

  it('refuses a handle to anyone but the caller who opened it', async () => {
    const { manager } = await startBrowser();
    const handle = await manager.openHandle(BROWSER, ALICE);

    await expect(callOn(manager, handle, 'recall', {}, BOB)).rejects.toThrow(HandleError);
  });

  it('closes the downstream session with the handle', async () => {
    const { manager, remote } = await startBrowser();
    const handle = await manager.openHandle(BROWSER, ALICE);
    await callOn(manager, handle, 'recall');

    await manager.closeHandle(BROWSER, handle, ALICE);

    await expect.poll(() => remote.openSessions()).toBe(0);
    await expect(callOn(manager, handle, 'recall')).rejects.toThrow(HandleError);
  });

  it('closes a handle and its downstream session after the idle timeout', async () => {
    const handleIdleTimeoutMs = 50;
    const { manager, remote } = await startBrowser({}, { handleIdleTimeoutMs });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const handle = await manager.openHandle(BROWSER, ALICE);
    await callOn(manager, handle, 'recall');
    expect(remote.openSessions()).toBe(1);

    vi.advanceTimersByTime(handleIdleTimeoutMs);
    // Real timers again: `expect.poll` advances fake ones on every try.
    vi.useRealTimers();

    await expect.poll(() => remote.openSessions(), { timeout: 20_000 }).toBe(0);
    await expect(callOn(manager, handle, 'recall')).rejects.toThrow(HandleError);
  });

  it('refuses a handle on a shared server', async () => {
    const { manager } = await startBrowser({ isolation: ISOLATION_SHARED });

    await expect(manager.openHandle(BROWSER, ALICE)).rejects.toThrow(/does not hand out sessions/);
  });

  it.each([
    ['made shared', { isolation: ISOLATION_SHARED }],
    ['disabled', { enabled: false }],
    ['moved to another URL', { transport: { type: 'streamable-http', url: 'http://127.0.0.1:1/mcp', headers: {} } }],
  ])('forgets every handle on a server that is %s', async (_change, edit) => {
    const { manager, config } = await startBrowser();
    const handle = await manager.openHandle(BROWSER, ALICE);

    const edited: StoredServer = { ...config, ...edit } as StoredServer;
    await manager.reconcile([edited]);

    await expect(callOn(manager, handle, 'recall')).rejects.toThrow(HandleError);
  });

  it("keeps a workspace member's handles apart from its server's own", async () => {
    const { manager, config } = await startBrowser();
    const workspace = storedWorkspace({
      name: 'Acme',
      slug: 'acme',
      enabled: true,
      members: { browser: { enabled: true } },
    });
    await manager.reconcile([config], [workspace]);
    const member = workspaceInstanceKey(workspace.id, BROWSER);
    const handle = await manager.openHandle(member, ALICE);

    await expect(manager.withHandle(BROWSER, handle, ALICE, (c) => c.listTools())).rejects.toThrow(HandleError);
    expect(await manager.withHandle(member, handle, ALICE, async (c) => (await c.listTools()).tools.length)).toBe(2);
  });
});

/**
 * Serves a proxy for the `browser` server on an endpoint of its own, as the router does.
 *
 * @param register - Fills each instance: the 1:1 proxy or the aggregate.
 * @returns The endpoint, closed after the test.
 */
function endpointOver(
  register: (server: McpServer, session: UpstreamSession | undefined, scope: EndpointScope) => void,
): McpEndpoint {
  const scope: EndpointScope = {
    servers: () => [{ name: 'browser', key: BROWSER }],
    origin: () => ({ endpoint: EndpointKind.Aggregate }),
  };
  const endpoint = new McpEndpoint({
    identify: () => ({ name: 'test', capabilities: PROXY_CAPABILITIES }),
    register: (server, session) => register(server, session, scope),
    settings: () => ({ sessionIdleTimeoutMs: 60_000, maxSessions: 100 }),
  });
  cleanups.push(() => endpoint.close());
  return endpoint;
}

/** The two proxies, each with the name its tools are listed under. */
const PROXIES = [
  {
    kind: '1:1',
    prefix: '',
    register:
      (manager: GatewayManager) => (server: McpServer, session: UpstreamSession | undefined, scope: EndpointScope) =>
        registerDirect(server, 'browser', scopedDeps(manager, scope), session),
  },
  {
    kind: 'aggregate',
    prefix: 'browser__',
    register:
      (manager: GatewayManager) => (server: McpServer, session: UpstreamSession | undefined, scope: EndpointScope) =>
        registerAggregate(server, scopedDeps(manager, scope), session),
  },
] as const;

for (const [era, connect] of BOTH_ERAS) {
  for (const { kind, prefix, register } of PROXIES) {
    describe(`a server isolated by handle, behind the ${kind} proxy, ${era} era`, () => {
      /**
       * Connects a client to the proxy over a fresh stateful server.
       *
       * @returns The client.
       */
      async function connectBrowser(): Promise<Client> {
        const { manager } = await startBrowser();
        const client = await connect(endpointOver(register(manager)));
        cleanups.push(() => client.close());
        return client;
      }

      /**
       * Opens a session through the proxy.
       *
       * @param client - The upstream client.
       * @returns The handle.
       */
      async function openSession(client: Client): Promise<string> {
        const result = await client.callTool({ name: `${prefix}${OPEN_SESSION_TOOL}`, arguments: {} });
        const handle = (result.structuredContent as Record<string, unknown> | undefined)?.[SESSION_HANDLE_ARG];
        expect(typeof handle).toBe('string');
        return String(handle);
      }

      it('lists the session tools and the handle argument', async () => {
        const client = await connectBrowser();

        const { tools } = await client.listTools();

        expect(tools.map(({ name }) => name)).toEqual([
          `${prefix}${OPEN_SESSION_TOOL}`,
          `${prefix}${CLOSE_SESSION_TOOL}`,
          `${prefix}remember`,
          `${prefix}recall`,
        ]);
        expect(tools[2]?.inputSchema.required).toContain(SESSION_HANDLE_ARG);
      });

      it('keeps the state of two sessions apart, over one upstream connection', async () => {
        const client = await connectBrowser();
        const first = await openSession(client);
        const second = await openSession(client);
        const call = async (handle: string, name: string, args: Record<string, unknown> = {}) =>
          textOf(
            await client.callTool({ name: `${prefix}${name}`, arguments: { ...args, [SESSION_HANDLE_ARG]: handle } }),
          );

        await call(first, 'remember', { value: 'one' });
        await call(second, 'remember', { value: 'two' });

        expect(await call(first, 'recall')).toBe('one');
        expect(await call(second, 'recall')).toBe('two');
      });

      it('answers a call without a handle, or with a closed one, with a tool error the model can act on', async () => {
        const client = await connectBrowser();
        const handle = await openSession(client);
        await client.callTool({ name: `${prefix}${CLOSE_SESSION_TOOL}`, arguments: { [SESSION_HANDLE_ARG]: handle } });

        const missing = await client.callTool({ name: `${prefix}recall`, arguments: {} });
        const closed = await client.callTool({ name: `${prefix}recall`, arguments: { [SESSION_HANDLE_ARG]: handle } });

        expect(missing.isError).toBe(true);
        expect(textOf(missing)).toContain(OPEN_SESSION_TOOL);
        expect(closed.isError).toBe(true);
        expect(textOf(closed)).toContain('Unknown or expired');
      });
    });
  }
}
