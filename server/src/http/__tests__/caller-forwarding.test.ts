import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MODERN_PROTOCOL_VERSION, ProtocolEra } from '@cubicecho/mcp-host';
import { type ServerConfig, serverConfigSchema, type WorkspaceMember } from '@mcp-router/shared';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestAuth, mintTestKey, signInTestOperator } from '../../auth/__tests__/test-auth.ts';
import type { Auth } from '../../auth/better-auth.ts';
import type { ConfigStore } from '../../config/store.ts';
import { createTestDb, createTestStore, resetTestDb } from '../../db/__tests__/test-db.ts';
import type { Database } from '../../db/client.ts';
import { workspaces } from '../../db/tables/workspaces.ts';
import { type RecordingServer, serveRecording } from '../../gateway/__tests__/fixtures/recording-server.ts';
import { CALLER_META_KEY, EndpointKind } from '../../gateway/caller-context.ts';
import { GatewayManager } from '../../gateway/manager.ts';
import { McpMethod } from '../../gateway/mcp-method.ts';
import { createApp } from '../app.ts';

/** The server every test proxies to. */
const SERVER = 'notes';
/** The workspace it is a member of. */
const SLUG = 'team';
/** What a client claiming to be someone else sends. */
const FORGED = { [CALLER_META_KEY]: { owner: 'key:someone-else' } };

/** Every endpoint, with the prefix it names the server's tools under and what it says it is. */
const ENDPOINTS = [
  { url: '/mcp', prefix: `${SERVER}__`, origin: { endpoint: EndpointKind.Aggregate } },
  { url: `/mcp/${SERVER}`, prefix: '', origin: { endpoint: EndpointKind.Server } },
  { url: `/mcp/w/${SLUG}`, prefix: `${SERVER}__`, origin: { endpoint: EndpointKind.Workspace, workspace: SLUG } },
];

/** Every other request the router proxies, by what a client calls; `prefix` is the endpoint's. */
const REQUESTS: Array<{ method: string; send: (client: Client, prefix: string) => Promise<unknown> }> = [
  { method: McpMethod.ToolsList, send: (client) => client.listTools() },
  { method: McpMethod.ResourcesList, send: (client) => client.listResources() },
  { method: McpMethod.ResourceTemplatesList, send: (client) => client.listResourceTemplates() },
  { method: McpMethod.PromptsList, send: (client) => client.listPrompts() },
  {
    method: McpMethod.ResourcesRead,
    send: (client, prefix) => client.readResource({ uri: `${prefix}note://one`, _meta: FORGED }),
  },
  {
    method: McpMethod.PromptsGet,
    send: (client, prefix) => client.getPrompt({ name: `${prefix}greet`, arguments: { who: 'you' }, _meta: FORGED }),
  },
  {
    method: McpMethod.CompletionComplete,
    send: (client, prefix) =>
      client.complete({
        ref: { type: 'ref/resource', uri: `${prefix}note://{id}` },
        argument: { name: 'id', value: '' },
        _meta: FORGED,
      }),
  },
];

/** What a server is told of where a try-it call on it was made. */
const ON_SERVER = { endpoint: EndpointKind.Ui };
/** And of one made through the workspace. */
const IN_WORKSPACE = { endpoint: EndpointKind.Ui, workspace: SLUG };

/** One try-it mutation: its arguments past the id, the fields it selects, and the request it sends the server. */
interface TryIt {
  field: string;
  args: string;
  select: string;
  method: string;
  origin: typeof ON_SERVER | typeof IN_WORKSPACE;
}

const CALL_SERVER_TOOL: TryIt = {
  field: 'callServerTool',
  args: 'tool: "echo"',
  select: 'isError',
  method: McpMethod.ToolsCall,
  origin: ON_SERVER,
};
const CALL_WORKSPACE_TOOL: TryIt = {
  field: 'callWorkspaceTool',
  args: `tool: "${SERVER}__echo"`,
  select: 'isError',
  method: McpMethod.ToolsCall,
  origin: IN_WORKSPACE,
};
const TRY_IT_READS: TryIt[] = [
  {
    field: 'readServerResource',
    args: 'uri: "note://one"',
    select: 'contents',
    method: McpMethod.ResourcesRead,
    origin: ON_SERVER,
  },
  {
    field: 'readWorkspaceResource',
    args: `uri: "${SERVER}__note://one"`,
    select: 'contents',
    method: McpMethod.ResourcesRead,
    origin: IN_WORKSPACE,
  },
];
/** Every try-it mutation. */
const TRY_IT: TryIt[] = [
  CALL_SERVER_TOOL,
  CALL_WORKSPACE_TOOL,
  ...TRY_IT_READS,
  {
    field: 'getServerPrompt',
    args: 'prompt: "greet", arguments: { who: "you" }',
    select: 'messages',
    method: McpMethod.PromptsGet,
    origin: ON_SERVER,
  },
  {
    field: 'getWorkspacePrompt',
    args: `prompt: "${SERVER}__greet", arguments: { who: "you" }`,
    select: 'messages',
    method: McpMethod.PromptsGet,
    origin: IN_WORKSPACE,
  },
];

const ERAS = [ProtocolEra.Modern, ProtocolEra.Legacy];

describe('telling a server who calls it', () => {
  let database: Database;
  let dataDir: string;
  let store: ConfigStore;
  let auth: Auth;
  let manager: GatewayManager;
  let token: string;
  let port: number;
  let downstream: RecordingServer;
  /** Undone after each test, newest first. */
  let cleanups: Array<() => unknown>;

  beforeAll(async () => {
    database = await createTestDb();
  });

  afterAll(() => database.close());

  beforeEach(async () => {
    cleanups = [];
    delete process.env.MCP_ROUTER_TOKEN;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    dataDir = await mkdtemp(path.join(tmpdir(), 'mcp-router-caller-'));
    await resetTestDb(database);
    store = await createTestStore(database, dataDir);
    auth = createTestAuth(database.db);
    token = await mintTestKey(database.db, auth, 'build agent');
    manager = new GatewayManager(() => store.getSettings());
    const { app, closeSessions } = createApp({
      db: database.db,
      auth,
      store,
      manager,
      appDistDir: path.join(dataDir, 'no-such-dist'),
    });
    const httpServer = createServer(app);
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    port = (httpServer.address() as AddressInfo).port;
    cleanups.push(async () => {
      await closeSessions();
      httpServer.closeAllConnections();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      await manager.stopAll();
    });
  });

  afterEach(async () => {
    for (const cleanup of cleanups.reverse()) {
      await cleanup();
    }
    await rm(dataDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  /** Saves the server's settings, and has the gateway take them in. */
  const configure = async (extra: Partial<ServerConfig> = {}) => {
    const config = {
      name: SERVER,
      source: { type: 'remote' },
      transport: { type: 'streamable-http', url: downstream.url },
      ...extra,
    };
    await store.saveServer(serverConfigSchema.parse(config));
    await manager.reconcile(store.getServers(), store.getWorkspaces());
  };

  /** Starts the downstream on one era, installed and in the workspace. */
  const install = async (extra: Partial<ServerConfig> = {}, era: ProtocolEra = ProtocolEra.Modern) => {
    downstream = await serveRecording(era);
    // First in the list, so it stops after the manager that reaches it.
    cleanups.unshift(() => downstream.close());
    await configure(extra);
    const id = store.getServerByName(SERVER)?.id ?? '';
    await store.saveWorkspace({ name: 'Team', slug: SLUG, enabled: true, members: { [id]: { enabled: true } } });
    await manager.reconcile(store.getServers(), store.getWorkspaces());
  };

  /** Connects a client to an endpoint, with the test's key unless the headers say otherwise. */
  const open = async (
    url: string,
    era: ProtocolEra,
    headers: Record<string, string> = {},
    key: string | null = token,
  ) => {
    const isModern = era === ProtocolEra.Modern;
    const client = new Client(
      { name: 'test-client', version: '1.0.0' },
      { versionNegotiation: { mode: isModern ? { pin: MODERN_PROTOCOL_VERSION } : 'legacy' } },
    );
    const authorization: Record<string, string> = key === null ? {} : { Authorization: `Bearer ${key}` };
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}${url}`), {
        requestInit: { headers: { ...authorization, ...headers } },
      }),
    );
    cleanups.push(() => client.close());
    return client;
  };

  /** The `_meta` of the last request the downstream received for a method. */
  const lastMeta = (method: string) => downstream.received(method).at(-1)?.params._meta ?? {};
  /** The caller in it. */
  const lastCaller = (method: string = McpMethod.ToolsCall) => lastMeta(method)[CALLER_META_KEY];

  /** Who the test's key is, as a server is told. */
  const keyCaller = async (key: string) => {
    const { key: verified } = await auth.api.verifyApiKey({ body: { key } });
    return { owner: `key:${verified?.id}`, keyName: verified?.name, userId: verified?.referenceId };
  };

  for (const era of ERAS) {
    describe(`a ${era} client`, () => {
      it.each(ENDPOINTS)('is named to a server it calls through $url', async ({ url, prefix, origin }) => {
        await install();
        const client = await open(url, era, { 'X-Run-Id': 'run-7' });

        await client.callTool({ name: `${prefix}echo`, arguments: {} });

        expect(lastCaller()).toEqual({ ...(await keyCaller(token)), ...origin, headers: { 'x-run-id': 'run-7' } });
      });

      it.each(ENDPOINTS)('is named on every other request through $url', async ({ url, prefix, origin }) => {
        await install();
        const client = await open(url, era);
        const expected = { ...(await keyCaller(token)), ...origin, headers: {} };

        for (const { method, send } of REQUESTS) {
          await send(client, prefix);
          expect(lastCaller(method), method).toEqual(expected);
        }
      });

      it.each(ENDPOINTS)('is never named through $url while forwarding is off', async ({ url, prefix }) => {
        await install({ forwardCaller: false });
        const client = await open(url, era);

        for (const { method, send } of REQUESTS) {
          await send(client, prefix);
          expect(downstream.received(method).length, method).toBeGreaterThan(0);
          expect(lastMeta(method), method).not.toHaveProperty([CALLER_META_KEY]);
        }
      });

      it.each([true, false])('cannot claim to be someone else, with forwarding set to %s', async (forwardCaller) => {
        await install({ forwardCaller });
        const client = await open('/mcp', era);

        await client.callTool({ name: `${SERVER}__echo`, _meta: { ...FORGED, 'com.example/kept': 1 } });

        const { owner } = await keyCaller(token);
        const expected = forwardCaller ? expect.objectContaining({ owner }) : undefined;
        expect(lastCaller()).toEqual(expected);
        expect(lastMeta(McpMethod.ToolsCall)).toMatchObject({ 'com.example/kept': 1 });
      });
    });
  }

  it('names the caller to a 2025-era server too', async () => {
    await install({}, ProtocolEra.Legacy);
    const client = await open('/mcp', ProtocolEra.Modern);

    await client.callTool({ name: `${SERVER}__echo` });

    expect(lastCaller()).toMatchObject(await keyCaller(token));
  });

  it('passes on the headers its list names, and no other', async () => {
    await install({ forwardHeaders: ['x-run-token'] });
    const client = await open('/mcp', ProtocolEra.Modern, { 'X-Run-Token': 'secret', 'X-Run-Id': 'run-7' });

    await client.callTool({ name: `${SERVER}__echo` });

    expect(lastCaller()).toMatchObject({ headers: { 'x-run-token': 'secret' } });
    expect(JSON.stringify(downstream.received(McpMethod.ToolsCall))).not.toContain('run-7');
  });

  it.each(ENDPOINTS)(
    'asks the server again for each caller through $url, however long an answer may be cached',
    async ({ url, prefix }) => {
      await install();
      const otherKey = await mintTestKey(database.db, auth, 'other agent');
      const clients = [await open(url, ProtocolEra.Modern), await open(url, ProtocolEra.Modern, {}, otherKey)];

      for (const client of clients) {
        await client.readResource({ uri: `${prefix}note://one` });
        await client.listTools();
      }

      const owners = (method: string) =>
        downstream
          .received(method)
          .map(({ params }) => (params._meta?.[CALLER_META_KEY] as { owner?: string } | undefined)?.owner);
      const expected = [(await keyCaller(token)).owner, (await keyCaller(otherKey)).owner];
      expect(owners(McpMethod.ResourcesRead)).toEqual(expected);
      expect(owners(McpMethod.ToolsList)).toEqual(expected);
    },
  );

  describe('the trace', () => {
    /** A request's place in a trace, as a header or `_meta` names it. */
    const PARENT = '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01';
    const OTHER_PARENT = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
    const STARTED = /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/;

    it.each(ENDPOINTS)("carries the client's trace headers through $url, on every request", async ({ url, prefix }) => {
      await install();
      const client = await open(url, ProtocolEra.Modern, { traceparent: PARENT, tracestate: 'vendor=1' });

      await client.callTool({ name: `${prefix}echo` });
      for (const { send } of REQUESTS) {
        await send(client, prefix);
      }

      for (const method of [McpMethod.ToolsCall, ...REQUESTS.map((sent) => sent.method)]) {
        expect(lastMeta(method), method).toMatchObject({ traceparent: PARENT, tracestate: 'vendor=1' });
      }
    });

    it("prefers the trace in the request's _meta, with only that one's state", async () => {
      await install();
      const client = await open('/mcp', ProtocolEra.Legacy, { traceparent: PARENT, tracestate: 'vendor=1' });

      await client.callTool({ name: `${SERVER}__echo`, _meta: { traceparent: OTHER_PARENT } });
      await client.listTools({ _meta: { traceparent: OTHER_PARENT } });

      for (const method of [McpMethod.ToolsCall, McpMethod.ToolsList]) {
        expect(lastMeta(method), method).toMatchObject({ traceparent: OTHER_PARENT });
        expect(lastMeta(method), method).not.toHaveProperty('tracestate');
      }
    });

    it.each([
      ['no trace', undefined],
      ['one that is not a trace', 'not-a-trace'],
      ['the forbidden version', `ff${PARENT.slice(2)}`],
      ['a zero trace id', `00-${'0'.repeat(32)}-b7ad6b7169203331-01`],
      ['a zero span id', `00-0af7651916cd43dd8448eb211c80319c-${'0'.repeat(16)}-01`],
    ])('is started by the router for a request that names %s', async (_what, traceparent) => {
      await install();
      const client = await open('/mcp', ProtocolEra.Modern);
      const named = traceparent === undefined ? {} : { traceparent };

      await client.callTool({ name: `${SERVER}__echo`, _meta: { ...named, tracestate: 'vendor=1' } });

      const meta = lastMeta(McpMethod.ToolsCall);
      expect(meta.traceparent).toMatch(STARTED);
      expect(meta.traceparent).not.toBe(traceparent);
      expect(meta).not.toHaveProperty('tracestate');
    });

    it('is not added while forwarding is off, and a trace the client put in _meta passes as it did', async () => {
      await install({ forwardCaller: false });
      const client = await open('/mcp', ProtocolEra.Modern, { traceparent: PARENT });

      await client.callTool({ name: `${SERVER}__echo` });
      const fromHeader = lastMeta(McpMethod.ToolsCall);
      await client.callTool({ name: `${SERVER}__echo`, _meta: { traceparent: OTHER_PARENT } });

      expect(fromHeader).not.toHaveProperty('traceparent');
      expect(lastMeta(McpMethod.ToolsCall)).toMatchObject({ traceparent: OTHER_PARENT });
    });
  });

  describe('through a workspace with its own settings', () => {
    /** Sets the member's overrides, and calls the server through the workspace with both headers sent. */
    const callThroughMember = async (server: Partial<ServerConfig>, member: Partial<WorkspaceMember>) => {
      await install(server);
      const id = store.getServerByName(SERVER)?.id ?? '';
      const members = { [id]: { enabled: true, ...member } };
      const existing = store.getWorkspaceBySlug(SLUG);
      await store.saveWorkspace({ name: 'Team', slug: SLUG, enabled: true, ...existing, members });
      await manager.reconcile(store.getServers(), store.getWorkspaces());
      const client = await open(`/mcp/w/${SLUG}`, ProtocolEra.Modern, { 'X-Run-Id': 'run-7', 'X-Agent-Id': 'scout' });
      await client.callTool({ name: `${SERVER}__echo` });
    };

    it.each([
      ['turns forwarding on where the server has it off', { forwardCaller: false }, { forwardCaller: true }, true],
      ['turns it off where the server has it on', { forwardCaller: true }, { forwardCaller: false }, false],
      ['follows a server that has it off', { forwardCaller: false }, {}, false],
    ])('%s', async (_what, server, member, isNamed) => {
      await callThroughMember(server, member);
      expect(CALLER_META_KEY in lastMeta(McpMethod.ToolsCall)).toBe(isNamed);
    });

    it.each([
      ['sends its own headers in place of them', { forwardHeaders: ['x-agent-id'] }, { 'x-agent-id': 'scout' }],
      ['sends none for an empty list', { forwardHeaders: [] }, {}],
      ["sends the server's when it sets none", {}, { 'x-run-id': 'run-7' }],
    ])('%s', async (_what, member, headers) => {
      await callThroughMember({ forwardHeaders: ['x-run-id'] }, member);
      expect(lastCaller()).toMatchObject({ headers });
      expect((lastCaller() as { headers: object }).headers).toEqual(headers);
    });
  });

  it('keeps forwarded header values out of the activity log', async () => {
    await install({ forwardHeaders: ['x-run-token'] });
    const client = await open('/mcp', ProtocolEra.Modern, { 'X-Run-Token': 'secret' });

    await client.callTool({ name: `${SERVER}__echo` });

    const activity = manager.getActivity(store.getServerByName(SERVER)?.id ?? '');
    expect(activity).toHaveLength(1);
    expect(JSON.stringify(activity)).not.toContain('secret');
  });

  it('applies an edit to the next call, on the connection it has', async () => {
    await install();
    const client = await open('/mcp', ProtocolEra.Legacy, { 'X-Run-Id': 'run-7' });
    await client.callTool({ name: `${SERVER}__echo` });
    const id = store.getServerByName(SERVER)?.id ?? '';
    const { startedAt } = manager.status(id) ?? {};

    await configure({ forwardHeaders: [] });
    await client.callTool({ name: `${SERVER}__echo` });
    const withoutHeaders = lastCaller();
    await configure({ forwardCaller: false });
    await client.callTool({ name: `${SERVER}__echo` });

    expect(withoutHeaders).toMatchObject({ headers: {} });
    expect(lastMeta(McpMethod.ToolsCall)).not.toHaveProperty([CALLER_META_KEY]);
    expect(manager.status(id)?.startedAt).toBe(startedAt);
  });

  it('names a workspace by the slug it has now, on a session opened under its old one', async () => {
    await install();
    const client = await open(`/mcp/w/${SLUG}`, ProtocolEra.Legacy);
    const { sessionId } = client.transport ?? {};

    await database.db.update(workspaces).set({ slug: 'crew' }).where(eq(workspaces.slug, SLUG));
    await store.reload();
    await manager.reconcile(store.getServers(), store.getWorkspaces());
    // The session's client still posts to the old address, which no longer resolves, so the call is sent by hand.
    await request(`http://127.0.0.1:${port}`)
      .post('/mcp/w/crew')
      .set({ Authorization: `Bearer ${token}`, Accept: 'application/json, text/event-stream' })
      .set('mcp-session-id', sessionId ?? '')
      .send({ jsonrpc: '2.0', id: 9, method: McpMethod.ToolsCall, params: { name: `${SERVER}__echo` } });

    expect(lastCaller()).toMatchObject({ endpoint: EndpointKind.Workspace, workspace: 'crew' });
  });

  describe('on a try-it call', () => {
    /** Runs one try-it mutation with a credential, and expects it to succeed. */
    const tryIt = async (
      { field, args, select, origin }: TryIt,
      credential: string,
      headers: Record<string, string> = {},
    ) => {
      const id = origin === IN_WORKSPACE ? store.getWorkspaceBySlug(SLUG)?.id : store.getServerByName(SERVER)?.id;
      const res = await request(`http://127.0.0.1:${port}`)
        .post('/graphql')
        .set({ Authorization: `Bearer ${credential}`, ...headers })
        .send({ query: `mutation { ${field}(id: "${id}", ${args}) { ${select} } }` });
      expect(res.body.errors).toBeUndefined();
    };

    it.each(TRY_IT)('names the signed-in person through $field, with a trace', async (call) => {
      await install();
      const { token: session, userId } = await signInTestOperator(database.db, auth);

      await tryIt(call, session);

      expect(lastCaller(call.method)).toEqual({ owner: `user:${userId}`, userId, ...call.origin, headers: {} });
      expect(lastMeta(call.method)).toHaveProperty('traceparent');
    });

    it.each(TRY_IT)('names nobody through $field while forwarding is off', async (call) => {
      await install({ forwardCaller: false });
      const { token: session } = await signInTestOperator(database.db, auth);

      await tryIt(call, session, { 'X-Run-Id': 'run-7' });

      expect(downstream.received(call.method)).toHaveLength(1);
      expect(lastMeta(call.method)).not.toHaveProperty([CALLER_META_KEY]);
      expect(lastMeta(call.method)).not.toHaveProperty('traceparent');
    });

    it.each(TRY_IT)('names the API key $field is called with', async (call) => {
      await install();

      await tryIt(call, token);

      expect(lastCaller(call.method)).toEqual({ ...(await keyCaller(token)), ...call.origin, headers: {} });
    });

    it.each([
      { server: false, member: true },
      { server: true, member: false },
    ])('follows a member set to $member on a server set to $server', async ({ server, member }) => {
      await install({ forwardCaller: server });
      const workspace = store.getWorkspaceBySlug(SLUG);
      const id = store.getServerByName(SERVER)?.id ?? '';
      const members = { [id]: { enabled: true, forwardCaller: member } };
      await store.saveWorkspace({ name: 'Team', slug: SLUG, enabled: true, ...workspace, members });
      await manager.reconcile(store.getServers(), store.getWorkspaces());

      await tryIt(CALL_WORKSPACE_TOOL, token);

      expect(CALLER_META_KEY in lastMeta(McpMethod.ToolsCall)).toBe(member);
    });

    it('passes on the listed headers it came with, and no other', async () => {
      await install({ forwardHeaders: ['x-run-token'] });

      await tryIt(CALL_SERVER_TOOL, token, { 'X-Run-Token': 'secret', 'X-Run-Id': 'run-7' });

      expect(lastCaller()).toMatchObject({ headers: { 'x-run-token': 'secret' } });
      expect(JSON.stringify(downstream.received(McpMethod.ToolsCall))).not.toContain('run-7');
    });

    it('keeps forwarded header values out of the activity log', async () => {
      await install({ forwardHeaders: ['x-run-token'] });

      await tryIt(CALL_SERVER_TOOL, token, { 'X-Run-Token': 'secret' });

      expect(lastCaller()).toMatchObject({ headers: { 'x-run-token': 'secret' } });
      const activity = manager.getActivity(store.getServerByName(SERVER)?.id ?? '');
      expect(activity).toHaveLength(1);
      expect(JSON.stringify(activity)).not.toContain('secret');
    });

    it.each(TRY_IT_READS)(
      'asks the server again for each person through $field, however long an answer may be cached',
      async (call) => {
        await install();
        const first = await signInTestOperator(database.db, auth);
        const second = await signInTestOperator(database.db, auth, 'other@router.test');

        await tryIt(call, first.token);
        await tryIt(call, second.token);

        const callers = downstream.received(call.method).map(({ params }) => params._meta?.[CALLER_META_KEY]);
        expect(callers).toEqual([
          expect.objectContaining({ userId: first.userId }),
          expect.objectContaining({ userId: second.userId }),
        ]);
      },
    );
  });

  describe('on an open /mcp', () => {
    beforeEach(async () => {
      await store.updateSettings({ openMcp: true });
      await install();
    });

    it('names the caller of a live key', async () => {
      const client = await open('/mcp', ProtocolEra.Modern);
      await client.callTool({ name: `${SERVER}__echo` });
      expect(lastCaller()).toMatchObject(await keyCaller(token));
    });

    it.each([
      ['no key', null],
      ['a key that does not hold', 'mcpr_wrong'],
    ])('lets a client with %s in, as nobody, with its headers', async (_what, key) => {
      const client = await open('/mcp', ProtocolEra.Modern, { 'X-Agent-Id': 'scout' }, key);
      await client.callTool({ name: `${SERVER}__echo` });
      expect(lastCaller()).toEqual({
        owner: 'anonymous',
        endpoint: EndpointKind.Aggregate,
        headers: { 'x-agent-id': 'scout' },
      });
    });

    it('lets a client that sends two different keys in, as nobody', async () => {
      const client = await open('/mcp', ProtocolEra.Modern, { 'x-api-key': 'mcpr_other' });
      await client.callTool({ name: `${SERVER}__echo` });
      expect(lastCaller()).toMatchObject({ owner: 'anonymous' });
    });
  });
});
