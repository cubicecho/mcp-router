import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import {
  type ActivityEntry,
  CallVia,
  HttpStatus,
  type StoredServer,
  type StoredWorkspace,
  serverConfigSchema,
  settingsFileSchema,
  workspaceFileSchema,
} from '@mcp-router/shared';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { describe, expect, it } from 'vitest';
import { ACTIVITY_DEFAULTS } from '../../core/defaults.ts';
import { SERVER_VERSION } from '../../core/version.ts';
import { workspaceInstanceKey } from '../instance-key.ts';
import { GatewayManager } from '../manager.ts';
import { McpMethod } from '../mcp-method.ts';
import { ECHO_INSTRUCTIONS } from './fixtures/echo-instructions.ts';
import { storedServer, storedWorkspace, testId } from './fixtures/ids.ts';

const settings = settingsFileSchema.parse({});

/**
 * Parses a server config and gives it the id the store would.
 *
 * @param input - The config.
 * @returns The stored server.
 */
const parseServer = (input: Record<string, unknown>): StoredServer => storedServer(serverConfigSchema.parse(input));

/**
 * Parses a workspace, members keyed by server name, and gives it the ids the store would.
 *
 * @param input - The workspace.
 * @returns The stored workspace.
 */
const parseWorkspace = (input: Record<string, unknown>): StoredWorkspace =>
  storedWorkspace(workspaceFileSchema.parse(input));

/**
 * Names the instance a member of the Acme workspace runs as.
 *
 * @param name - The member's server name.
 * @returns Its workspace instance's key.
 */
const inAcme = (name: string): string => workspaceInstanceKey(testId('workspace:acme'), testId(name));
const { maxEntries, valueMaxChars } = ACTIVITY_DEFAULTS;
/**
 * Builds a remote server's config, at a URL nothing in these tests dials.
 *
 * @param name - The server's name.
 * @returns The parsed config.
 */
const remoteConfig = (name: string) =>
  parseServer({
    name,
    source: { type: 'remote' },
    transport: { type: 'streamable-http', url: 'https://example.com/mcp' },
  });

/**
 * Builds a manager over remote servers that are registered but never dialled.
 *
 * @param names - The servers.
 * @returns The reconciled manager.
 */
async function newManager(names: string[]): Promise<GatewayManager> {
  const manager = new GatewayManager(() => settings);
  await manager.reconcile(names.map(remoteConfig));
  return manager;
}

const baseEntry: Omit<ActivityEntry, 'id'> = {
  at: '2026-01-01T00:00:00.000Z',
  via: CallVia.Direct,
  method: McpMethod.ToolsCall,
  ok: true,
  durationMs: 1,
};

describe('GatewayManager activity log', () => {
  it('stores a detached clone of result, immune to later mutation of the caller value', async () => {
    const manager = await newManager(['a']);
    const result = { text: 'hi', nested: { count: 1 } };
    manager.recordActivity(testId('a'), { ...baseEntry, result });
    result.text = 'MUTATED';
    result.nested.count = 99;
    expect(manager.getActivity(testId('a'))[0]?.result).toEqual({ text: 'hi', nested: { count: 1 } });
  });

  it('drops activity for a server that is not currently managed', async () => {
    const manager = await newManager(['a']);
    manager.recordActivity('ghost', { ...baseEntry });
    expect(manager.getActivity('ghost')).toEqual([]);
    expect(manager.getActivity(testId('a'))).toEqual([]);
  });

  it('counts recorded calls and stamps the last-called time on the status', async () => {
    const manager = await newManager(['a']);
    expect(manager.status(testId('a'))?.callCount).toBe(0);
    expect(manager.status(testId('a'))?.lastCalledAt).toBeUndefined();

    manager.recordActivity(testId('a'), { ...baseEntry, at: '2026-01-01T00:00:00.000Z' });
    manager.recordActivity(testId('a'), { ...baseEntry, at: '2026-01-01T00:05:00.000Z' });

    expect(manager.status(testId('a'))?.callCount).toBe(2);
    expect(manager.status(testId('a'))?.lastCalledAt).toBe('2026-01-01T00:05:00.000Z');
  });

  it('does not count activity for an unmanaged server', async () => {
    const manager = await newManager(['a']);
    manager.recordActivity('ghost', { ...baseEntry });
    expect(manager.status('ghost')).toBeUndefined();
    expect(manager.status(testId('a'))?.callCount).toBe(0);
  });

  it('bounds the log to the newest entries, newest first', async () => {
    const manager = await newManager(['a']);
    const recorded = maxEntries + 50;
    for (let i = 0; i < recorded; i += 1) {
      manager.recordActivity(testId('a'), { ...baseEntry, target: `t${i}` });
    }
    const log = manager.getActivity(testId('a'));
    expect(log).toHaveLength(maxEntries);
    expect(log[0]?.target).toBe(`t${recorded - 1}`);
    expect(log.at(-1)?.target).toBe(`t${recorded - maxEntries}`);
  });

  it('truncates an over-large payload to a marker string', async () => {
    const manager = await newManager(['a']);
    manager.recordActivity(testId('a'), { ...baseEntry, result: { big: 'x'.repeat(valueMaxChars * 2) } });
    const stored = manager.getActivity(testId('a'))[0]?.result;
    expect(typeof stored).toBe('string');
    expect(stored).toContain('[truncated');
  });

  it('bounds over-large error and target strings too', async () => {
    const manager = await newManager(['a']);
    const target = `data:application/octet-stream;base64,${'A'.repeat(valueMaxChars * 2)}`;
    const error = `downstream failed: ${'x'.repeat(valueMaxChars * 2)}`;
    manager.recordActivity(testId('a'), { ...baseEntry, ok: false, target, error });
    const entry = manager.getActivity(testId('a'))[0];
    expect(entry?.error?.slice(0, valueMaxChars)).toBe(error.slice(0, valueMaxChars));
    expect(entry?.error?.length).toBeLessThan(error.length);
    expect(entry?.error).toContain('[truncated');
    expect(entry?.target?.slice(0, valueMaxChars)).toBe(target.slice(0, valueMaxChars));
    expect(entry?.target?.length).toBeLessThan(target.length);
    expect(entry?.target).toContain('[truncated');
  });

  it('never truncates in the middle of a surrogate pair', async () => {
    const manager = await newManager(['a']);
    // Serialized as `{"big":"…"}`: the padding puts the emoji's high surrogate exactly at the truncation index.
    const padding = 'x'.repeat(valueMaxChars - '{"big":"'.length - 1);
    manager.recordActivity(testId('a'), { ...baseEntry, result: { big: `${padding}😀${'y'.repeat(100)}` } });
    const stored = manager.getActivity(testId('a'))[0]?.result;
    expect(typeof stored).toBe('string');
    // No high surrogate left without its low half.
    expect(stored).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  });
});

describe('GatewayManager call timeout', () => {
  it("resolves a server's own call timeout over the router's, and a workspace instance's from its base", async () => {
    const current = settingsFileSchema.parse({ callTimeoutMs: 120_000 });
    const manager = new GatewayManager(() => current);
    await manager.reconcile(
      [remoteConfig('plain'), parseServer({ ...remoteConfig('slow'), callTimeoutMs: 900_000 })],
      [parseWorkspace({ name: 'Acme', slug: 'acme', members: { slow: {} } })],
    );

    expect(manager.callTimeoutMs(testId('plain'))).toBe(120_000);
    expect(manager.callTimeoutMs(testId('slow'))).toBe(900_000);
    expect(manager.callTimeoutMs(inAcme('slow'))).toBe(900_000);
    await manager.stopAll();
  });

  it('defaults to well past the SDK 60s that cut long tools off', () => {
    expect(settingsFileSchema.parse({}).callTimeoutMs).toBeGreaterThan(60_000);
  });
});

describe('GatewayManager workspaces', () => {
  const stdioConfig = (name: string) =>
    parseServer({
      name,
      source: { type: 'npm', package: `pkg-${name}` },
      transport: { type: 'stdio', command: 'node', args: ['base.js'] },
      env: { BASE: '1', SHARED: 'base' },
    });

  const workspace = (members: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    parseWorkspace({ name: 'Acme', slug: 'acme', members, ...extra });

  it('creates a workspace-scoped instance with per-member overrides applied', async () => {
    const manager = new GatewayManager(() => settings);
    await manager.reconcile(
      [stdioConfig('gh')],
      [workspace({ gh: { env: { SHARED: 'override', EXTRA: 'x' }, args: ['custom.js'] } })],
    );

    const status = manager.status(inAcme('gh'));
    expect(status).toBeDefined();
    // Keeps the base name (for tool namespacing) but with overrides merged in.
    expect(status?.config.name).toBe('gh');
    expect(status?.config.env).toEqual({ BASE: '1', SHARED: 'override', EXTRA: 'x' });
    expect(status?.config.transport).toMatchObject({ type: 'stdio', args: ['custom.js'] });
  });

  it('overrides a remote member URL while merging headers over the base', async () => {
    const manager = new GatewayManager(() => settings);
    const remote = parseServer({
      name: 'api',
      source: { type: 'remote' },
      transport: {
        type: 'streamable-http',
        url: 'http://localhost:1001/mcp',
        headers: { 'X-Base': 'base' },
      },
    });
    await manager.reconcile(
      [remote],
      [
        workspace({
          api: { url: 'http://localhost:1001/mcp/w/something', headers: { Authorization: 'Bearer scoped' } },
        }),
      ],
    );

    const transport = manager.status(inAcme('api'))?.config.transport;
    expect(transport).toMatchObject({
      type: 'streamable-http',
      url: 'http://localhost:1001/mcp/w/something',
      headers: { 'X-Base': 'base', Authorization: 'Bearer scoped' },
    });
  });

  it('leaves a remote member URL untouched when no url override is set', async () => {
    const manager = new GatewayManager(() => settings);
    const remote = parseServer({
      name: 'api',
      source: { type: 'remote' },
      transport: { type: 'streamable-http', url: 'http://localhost:1001/mcp' },
    });
    await manager.reconcile([remote], [workspace({ api: {} })]);

    expect(manager.status(inAcme('api'))?.config.transport).toMatchObject({
      url: 'http://localhost:1001/mcp',
    });
  });

  it('keeps workspace instances out of the base server views (statusAll / enabledServers)', async () => {
    const manager = new GatewayManager(() => settings);
    await manager.reconcile([stdioConfig('gh')], [workspace({ gh: {} })]);

    expect(manager.enabledServers().map((server) => server.name)).toEqual(['gh']);
    expect(manager.statusAll().map((s) => s.config.name)).toEqual(['gh']);
  });

  it('runs a workspace member even when its base server is globally disabled (independent scope)', async () => {
    const manager = new GatewayManager(() => settings);
    const disabledBase = parseServer({ ...stdioConfig('gh'), enabled: false });
    await manager.reconcile([disabledBase], [workspace({ gh: {} })]);

    // The base server is off globally...
    expect(manager.enabledServers().map((server) => server.name)).toEqual([]);
    // ...but its workspace-scoped instance is enabled and connectable.
    expect(manager.status(inAcme('gh'))?.config.enabled).toBe(true);
  });

  it('disables a workspace instance when the workspace itself is disabled', async () => {
    const manager = new GatewayManager(() => settings);
    await manager.reconcile([stdioConfig('gh')], [workspace({ gh: {} }, { enabled: false })]);

    expect(manager.status(inAcme('gh'))?.config.enabled).toBe(false);
  });

  it('refuses a client for a disabled workspace instance', async () => {
    const manager = new GatewayManager(() => settings);
    await manager.reconcile([stdioConfig('gh')], [workspace({ gh: {} }, { enabled: false })]);

    await expect(manager.getClient(inAcme('gh'))).rejects.toMatchObject({
      status: HttpStatus.NotFound,
      message: expect.stringContaining('Server "gh" is disabled'),
    });
  });

  it('drops workspace instances whose base server no longer exists', async () => {
    const manager = new GatewayManager(() => settings);
    await manager.reconcile([stdioConfig('gh')], [workspace({ gh: {}, ghost: {} })]);

    expect(manager.status(inAcme('gh'))).toBeDefined();
    expect(manager.status(inAcme('ghost'))).toBeUndefined();
  });

  it('removes a workspace instance when the workspace is removed on a later reconcile', async () => {
    const manager = new GatewayManager(() => settings);
    await manager.reconcile([stdioConfig('gh')], [workspace({ gh: {} })]);
    expect(manager.status(inAcme('gh'))).toBeDefined();

    await manager.reconcile([stdioConfig('gh')], []);
    expect(manager.status(inAcme('gh'))).toBeUndefined();
    // The base server survives.
    expect(manager.status(testId('gh'))).toBeDefined();
  });
});

describe('GatewayManager stdio failures', () => {
  const crashingConfig = (name: string, script: string) =>
    parseServer({
      name,
      source: { type: 'npm', package: 'none' },
      transport: { type: 'stdio', command: process.execPath, args: ['-e', script] },
    });

  it("reports the child's stderr rather than the transport's own close message", async () => {
    const manager = new GatewayManager(() => settings);
    await manager.reconcile([
      crashingConfig('boom', "console.error('ModuleNotFoundError: no module named x'); process.exit(1)"),
    ]);

    await expect(manager.getClient(testId('boom'))).rejects.toThrow(/Failed to connect to server "boom"/);
    const status = manager.status(testId('boom'));
    expect(status?.state).toBe('error');
    // The point of piping stderr: "MCP error -32000: Connection closed" explains nothing.
    expect(status?.lastError).toContain('ModuleNotFoundError: no module named x');
    await manager.stopAll();
  });

  it('clears a standing backoff on restart, so the retry dials and reports why it failed', async () => {
    const manager = new GatewayManager(() => settings);
    await manager.reconcile([crashingConfig('boom', "console.error('nope'); process.exit(1)")]);

    // First use dials and fails: 502, carrying what the child said.
    await expect(manager.getClient(testId('boom'))).rejects.toMatchObject({
      status: HttpStatus.BadGateway,
      detail: /nope/,
    });
    // Inside the backoff window an ordinary use is refused without dialling at all.
    await expect(manager.getClient(testId('boom'))).rejects.toMatchObject({ status: HttpStatus.ServiceUnavailable });
    // Restart is an explicit "try it again now", so it dials through the backoff
    // and answers with the failure rather than with the backoff it just cleared.
    await expect(manager.restart(testId('boom'))).rejects.toMatchObject({
      status: HttpStatus.BadGateway,
      detail: /nope/,
    });
    await manager.stopAll();
  });

  it('gives up on a child that spawns and never speaks, instead of waiting on it forever', async () => {
    // Small enough that a hang fails the test by timing out rather than by passing slowly.
    const impatient = settingsFileSchema.parse({ connectTimeoutMs: 300 });
    const manager = new GatewayManager(() => impatient);
    // Holds the event loop open and says nothing: no stdout, no exit, no stderr.
    // The SDK's own 60s bounds the initialize *request*, which this never answers.
    await manager.reconcile([crashingConfig('wedged', 'setInterval(() => {}, 1_000)')]);

    // A timeout, within the test's own timeout: the default 60s would have failed the test instead.
    await expect(manager.getClient(testId('wedged'))).rejects.toMatchObject({
      message: expect.stringContaining('Failed to connect to server "wedged"'),
      detail: expect.stringMatching(/timed out/i),
    });
    expect(manager.status(testId('wedged'))?.state).toBe('error');
    await manager.stopAll();
  });

  it('honours an edited connect timeout on the next reconcile, without a restart', async () => {
    // Starts patient, so a manager that captured the timeout at construction would sit on
    // the default 60s below and fail this test by timing out rather than by asserting.
    let current = settings;
    const manager = new GatewayManager(() => current);
    await manager.reconcile([crashingConfig('wedged', 'setInterval(() => {}, 1_000)')]);

    // The operator changes the setting and the store's change event reconciles. The row is
    // re-read, so the new patience applies at the next connect.
    current = settingsFileSchema.parse({ connectTimeoutMs: 300 });
    await manager.reconcile([crashingConfig('wedged', 'setInterval(() => {}, 1_000)')]);

    await expect(manager.getClient(testId('wedged'))).rejects.toMatchObject({
      message: expect.stringContaining('Failed to connect to server "wedged"'),
      detail: expect.stringMatching(/timed out/i),
    });
    await manager.stopAll();
  });

  it('backs off a second connect after a crash, without spawning again', async () => {
    const manager = new GatewayManager(() => settings);
    await manager.reconcile([crashingConfig('flaky', 'process.exit(1)')]);

    await expect(manager.getClient(testId('flaky'))).rejects.toThrow();
    await expect(manager.getClient(testId('flaky'))).rejects.toThrow(/crashed recently; retrying is backed off/);
    await manager.stopAll();
  });
});

describe('GatewayManager lifecycle over the pool', () => {
  const echoServer = path.join(import.meta.dirname, 'fixtures/echo-server.ts');
  const echoConfig = (name: string, overrides: Record<string, unknown> = {}) =>
    parseServer({
      name,
      source: { type: 'npm', package: 'none' },
      transport: { type: 'stdio', command: process.execPath, args: [echoServer] },
      ...overrides,
    });

  it('registers a server without spawning it, and spawns on the first use', async () => {
    const manager = new GatewayManager(() => settings);
    await manager.reconcile([echoConfig('echo')]);
    try {
      // Registered, but lazily: no child yet, and nothing is wrong with that.
      expect(manager.status(testId('echo'))).toMatchObject({ state: 'stopped', pid: undefined });
      expect(manager.runningCount()).toBe(0);

      const client = await manager.getClient(testId('echo'));
      expect((await client.listTools()).tools.map((t) => t.name)).toEqual(['pid', 'caller']);

      const status = manager.status(testId('echo'));
      expect(status?.state).toBe('running');
      expect(status?.pid).toBeGreaterThan(0);
      expect(status?.startedAt).toBeTruthy();
      expect(manager.runningCount()).toBe(1);
    } finally {
      await manager.stopAll();
    }
  });

  it('restart replaces the child with a new process', async () => {
    const manager = new GatewayManager(() => settings);
    await manager.reconcile([echoConfig('echo')]);
    try {
      await manager.getClient(testId('echo'));
      const before = manager.status(testId('echo'))?.pid;

      await manager.restart(testId('echo'));
      const after = manager.status(testId('echo'))?.pid;

      expect(before).toBeGreaterThan(0);
      expect(after).toBeGreaterThan(0);
      expect(after).not.toBe(before);
      expect(manager.status(testId('echo'))?.state).toBe('running');
    } finally {
      await manager.stopAll();
    }
  });

  it('introduces the router to the downstream by its own name and version', async () => {
    const manager = new GatewayManager(() => settings);
    await manager.reconcile([echoConfig('echo')]);
    try {
      const client = await manager.getClient(testId('echo'));
      const result = await client.callTool({ name: 'caller', arguments: {} });

      // `clientInfo` is the whole of what a dialled server learns about its caller, and it
      // ends up in that server's own logs — so both halves have to be true. The pool used to
      // fill the version in with a constant `0.1.0` (upstream agent-mcp-pool#60).
      expect(result).toMatchObject({
        content: [{ type: 'text', text: `mcp-router ${SERVER_VERSION}` }],
      });
    } finally {
      await manager.stopAll();
    }
  });

  it("remembers the downstream's instructions and capabilities, and forgets them on an edit", async () => {
    const manager = new GatewayManager(() => settings);
    await manager.reconcile([echoConfig('echo')]);
    try {
      // Nothing has handshaken yet, and both arrive nowhere but in the initialize
      // result — so there is nothing to know and it does not go and find out.
      expect(manager.handshake(testId('echo')).instructions).toBeUndefined();
      expect(manager.handshake(testId('echo')).capabilities).toBeUndefined();
      expect(manager.status(testId('echo'))?.state).toBe('stopped');

      await manager.getClient(testId('echo'));
      expect(manager.handshake(testId('echo')).instructions).toBe(ECHO_INSTRUCTIONS);
      // The fixture registers tools and nothing else, so that is what the 1:1
      // endpoint in front of it has to declare.
      expect(manager.handshake(testId('echo')).capabilities).toMatchObject({ tools: expect.anything() });
      expect(manager.handshake(testId('echo')).capabilities?.resources).toBeUndefined();

      // A changed command is a different server; its old guidance and its old
      // method list are not evidence about the new one.
      await manager.reconcile([echoConfig('echo', { env: { CHANGED: '1' } })]);
      expect(manager.handshake(testId('echo')).instructions).toBeUndefined();
      expect(manager.handshake(testId('echo')).capabilities).toBeUndefined();
    } finally {
      await manager.stopAll();
    }
  });

  it("keeps a remote server's instructions, capabilities and tool count across an env edit", async () => {
    // A remote server has no child to hand `env` to, so the pool keeps the connection
    // it has — and what was read from that connection is still true of it.
    let initializes = 0;
    const httpServer = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(chunk as Buffer);
      }
      const body: unknown = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
      if ((body as { method?: string } | undefined)?.method === 'initialize') {
        initializes += 1;
      }
      const server = new McpServer({ name: 'remote', version: '1.0.0' }, { instructions: ECHO_INSTRUCTIONS });
      server.tool('noop', 'Does nothing.', {}, () => ({ content: [] }));
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on('close', () => void server.close());
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    });
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const { port } = httpServer.address() as AddressInfo;
    const remote = (env?: Record<string, string>) =>
      parseServer({
        name: 'remote',
        source: { type: 'remote' },
        transport: { type: 'streamable-http', url: `http://127.0.0.1:${port}/mcp` },
        env,
      });

    const manager = new GatewayManager(() => settings);
    await manager.reconcile([remote()]);
    try {
      await manager.getClient(testId('remote'));
      manager.recordToolCount(testId('remote'), 1);
      expect(initializes).toBe(1);

      await manager.reconcile([remote({ UNUSED: '1' })]);

      expect(manager.status(testId('remote'))?.toolCount).toBe(1);
      expect(manager.handshake(testId('remote')).instructions).toBe(ECHO_INSTRUCTIONS);
      expect(manager.handshake(testId('remote')).capabilities).toMatchObject({ tools: expect.anything() });
      await manager.getClient(testId('remote'));
      expect(initializes).toBe(1);
    } finally {
      await manager.stopAll();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    }
  });

  describe('a remote server that drops its session', () => {
    /** A remote MCP server whose sessions the test can take away, and which can be switched from stateless to stateful. */
    async function sessionServer(options: { stateful: boolean }) {
      const sessions = new Map<string, StreamableHTTPServerTransport>();
      let initializes = 0;
      const serve = async (transport: StreamableHTTPServerTransport) => {
        const server = new McpServer({ name: 'remote', version: '1.0.0' });
        server.tool('noop', 'Does nothing.', {}, () => ({ content: [] }));
        await server.connect(transport);
        return server;
      };
      const httpServer = createServer(async (req, res) => {
        const chunks: Buffer[] = [];
        for await (const chunk of req) {
          chunks.push(chunk as Buffer);
        }
        const body: unknown = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
        const initialize = (body as { method?: string } | undefined)?.method === 'initialize';
        initializes += initialize ? 1 : 0;
        if (!options.stateful) {
          const transport = new StreamableHTTPServerTransport({
            sessionIdGenerator: undefined,
            enableJsonResponse: true,
          });
          const server = await serve(transport);
          res.on('close', () => void server.close());
          await transport.handleRequest(req, res, body);
          return;
        }
        const id = req.headers['mcp-session-id'];
        if (typeof id === 'string') {
          const known = sessions.get(id);
          if (!known) {
            res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"Unknown MCP session"}');
            return;
          }
          await known.handleRequest(req, res, body);
          return;
        }
        if (!initialize) {
          res.writeHead(400, { 'content-type': 'application/json' }).end('{"error":"Missing Mcp-Session-Id header"}');
          return;
        }
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => `session-${initializes}`,
          enableJsonResponse: true,
          onsessioninitialized: (newId) => {
            sessions.set(newId, transport);
          },
        });
        await serve(transport);
        await transport.handleRequest(req, res, body);
      });
      await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
      const { port } = httpServer.address() as AddressInfo;
      const manager = new GatewayManager(() => settings);
      await manager.reconcile([
        parseServer({
          name: 'remote',
          source: { type: 'remote' },
          transport: { type: 'streamable-http', url: `http://127.0.0.1:${port}/mcp` },
        }),
      ]);
      return {
        manager,
        options,
        initializes: () => initializes,
        forgetSessions: () => sessions.clear(),
        close: async () => {
          await manager.stopAll();
          httpServer.closeAllConnections();
          await new Promise<void>((resolve) => httpServer.close(() => resolve()));
        },
      };
    }

    const toolNames = (manager: GatewayManager) =>
      manager.withClient(testId('remote'), async (client) => (await client.listTools()).tools.map((tool) => tool.name));

    it('reconnects and answers the request that found the session gone', async () => {
      const remote = await sessionServer({ stateful: true });
      try {
        expect(await toolNames(remote.manager)).toEqual(['noop']);
        remote.forgetSessions();

        // The bare client is what every request used to get: it keeps the dead id.
        const stale = await remote.manager.getClient(testId('remote'));
        await expect(stale.listTools()).rejects.toThrow(/Unknown MCP session/);

        expect(await toolNames(remote.manager)).toEqual(['noop']);
        expect(remote.initializes()).toBe(2);
        expect(await remote.manager.getClient(testId('remote'))).not.toBe(stale);
      } finally {
        await remote.close();
      }
    });

    it('reconnects once for a burst of requests that all find the session gone', async () => {
      const remote = await sessionServer({ stateful: true });
      try {
        await toolNames(remote.manager);
        remote.forgetSessions();

        const results = await Promise.all([
          toolNames(remote.manager),
          toolNames(remote.manager),
          toolNames(remote.manager),
        ]);

        expect(results).toEqual([['noop'], ['noop'], ['noop']]);
        expect(remote.initializes()).toBe(2);
      } finally {
        await remote.close();
      }
    });

    it('reconnects when a server it joined stateless starts asking for a session id', async () => {
      const remote = await sessionServer({ stateful: false });
      try {
        await toolNames(remote.manager);
        remote.options.stateful = true;

        expect(await toolNames(remote.manager)).toEqual(['noop']);
        expect(remote.initializes()).toBe(2);
      } finally {
        await remote.close();
      }
    });

    it('leaves any other failure to the caller, on the connection it had', async () => {
      const remote = await sessionServer({ stateful: true });
      try {
        const before = await remote.manager.getClient(testId('remote'));
        let runs = 0;

        await expect(
          remote.manager.withClient(testId('remote'), async () => {
            runs += 1;
            throw new Error('tool blew up');
          }),
        ).rejects.toThrow('tool blew up');

        expect(runs).toBe(1);
        expect(await remote.manager.getClient(testId('remote'))).toBe(before);
        expect(remote.initializes()).toBe(1);
      } finally {
        await remote.close();
      }
    });
  });

  it('closes the child when the server is disabled, and drops it from the aggregate', async () => {
    const manager = new GatewayManager(() => settings);
    await manager.reconcile([echoConfig('echo')]);
    try {
      await manager.getClient(testId('echo'));
      expect(manager.enabledServers().map((server) => server.name)).toEqual(['echo']);

      await manager.reconcile([echoConfig('echo', { enabled: false })]);

      expect(manager.status(testId('echo'))).toMatchObject({ state: 'stopped', pid: undefined });
      expect(manager.enabledServers().map((server) => server.name)).toEqual([]);
      await expect(manager.getClient(testId('echo'))).rejects.toMatchObject({
        status: HttpStatus.NotFound,
        message: expect.stringContaining('Server "echo" is disabled'),
      });
    } finally {
      await manager.stopAll();
    }
  });

  it('404s an instance key nothing is configured for', async () => {
    const manager = new GatewayManager(() => settings);
    await manager.reconcile([echoConfig('echo')]);
    await expect(manager.getClient('ghost')).rejects.toMatchObject({
      status: HttpStatus.NotFound,
      message: expect.stringContaining('Unknown server "ghost"'),
    });
    await manager.stopAll();
  });

  it('gives a workspace member its own child, independent of the base server', async () => {
    const manager = new GatewayManager(() => settings);
    const workspace = parseWorkspace({
      name: 'Acme',
      slug: 'acme',
      members: { echo: {} },
    });
    await manager.reconcile([echoConfig('echo')], [workspace]);
    try {
      await manager.getClient(testId('echo'));
      await manager.getClient(inAcme('echo'));

      const base = manager.status(testId('echo'))?.pid;
      const scoped = manager.status(inAcme('echo'))?.pid;
      expect(base).toBeGreaterThan(0);
      expect(scoped).toBeGreaterThan(0);
      expect(scoped).not.toBe(base);
      // Two children, but only the base server is a "server" to the API.
      expect(manager.runningCount()).toBe(1);
      expect(manager.statusAll().map((s) => s.config.name)).toEqual(['echo']);
    } finally {
      await manager.stopAll();
    }
  });
});
