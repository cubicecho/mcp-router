import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  fromJsonSchema,
  LEGACY_PROTOCOL_VERSIONS,
  MODERN_PROTOCOL_VERSION,
  ProtocolEra,
  SdkError,
  SdkErrorCode,
} from '@cubicecho/mcp-host';
import {
  CallVia,
  ErrorCode,
  HttpStatus,
  ISOLATION_HANDLE,
  ISOLATION_SHARED,
  SourceType,
  serverConfigSchema,
  TRANSPORT_STREAMABLE_HTTP,
} from '@mcp-router/shared';
import {
  Client,
  type ClientCapabilities,
  Client as DownstreamSdkClient,
  type FetchLike,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestAuth, mintTestKey } from '../../auth/__tests__/test-auth.ts';
import type { Auth } from '../../auth/better-auth.ts';
import type { ConfigStore } from '../../config/store.ts';
import { CONNECTION_DEFAULTS } from '../../core/defaults.ts';
import { httpUpstreamFailed } from '../../core/errors.ts';
import { SERVER_VERSION } from '../../core/version.ts';
import { createTestDb, createTestStore, resetTestDb } from '../../db/__tests__/test-db.ts';
import type { Database } from '../../db/client.ts';
import { ECHO_INSTRUCTIONS } from '../../gateway/__tests__/fixtures/echo-instructions.ts';
import { withListRequests } from '../../gateway/__tests__/fixtures/fake-downstream.ts';
import { serveRemote } from '../../gateway/__tests__/fixtures/remote-server.ts';
import { serveStateful } from '../../gateway/__tests__/fixtures/stateful-server.ts';
import { workspaceInstanceKey } from '../../gateway/instance-key.ts';
import { GatewayManager } from '../../gateway/manager.ts';
import { McpMethod } from '../../gateway/mcp-method.ts';
import { OPEN_SESSION_TOOL, SESSION_HANDLE_ARG } from '../../gateway/session-handles.ts';
import { type BuiltApp, createApp } from '../app.ts';

/**
 * A downstream client that never connects, with the given methods standing in for its own.
 *
 * @param stub - The methods a test answers; the rest are the real client's, which fail unconnected.
 */
function fakeClient(stub: Partial<DownstreamSdkClient>): DownstreamSdkClient {
  return Object.assign(
    new DownstreamSdkClient({ name: 'fake-downstream', version: SERVER_VERSION }),
    withListRequests(stub),
  );
}

/** Stand a stub in for a server's downstream client, at the one door a resolver sends a request through. */
function stubDownstream(manager: GatewayManager, stub: Partial<DownstreamSdkClient>) {
  vi.spyOn(manager, 'withClient').mockImplementation(async (_name, run) => run(fakeClient(stub)));
}

/** Bytes in a mebibyte, the unit `express.json` reads `mb` in. */
const BYTES_PER_MB = 1024 * 1024;

/** A JSON body just over the router's cap, which is written in whole megabytes. */
function overTheCap(): string {
  const megabytes = Number.parseInt(CONNECTION_DEFAULTS.bodyLimit, 10);
  const padding = 'x'.repeat(megabytes * BYTES_PER_MB);
  return JSON.stringify({ padding });
}

/** A remote server that is never reached: every test that calls it stubs its downstream client. */
const HOSTED = serverConfigSchema.parse({
  name: 'hosted',
  source: { type: 'remote' },
  transport: { type: 'streamable-http', url: 'https://mcp.example.com/mcp', headers: {} },
});

/** An id no server or workspace has. */
const GHOST_ID = '00000000-0000-7000-8000-000000000000';

/**
 * Finds the id a store holds a server under.
 *
 * @param store - The store.
 * @param name - The server's name.
 * @returns Its id, or one no server has.
 */
const serverIdOf = (store: ConfigStore, name: string) => store.getServerByName(name)?.id ?? GHOST_ID;

/**
 * Finds the id a store holds a workspace under.
 *
 * @param store - The store.
 * @param slug - The workspace's slug.
 * @returns Its id, or one no workspace has.
 */
const workspaceIdOf = (store: ConfigStore, slug: string) => store.getWorkspaceBySlug(slug)?.id ?? GHOST_ID;

describe('the management API over /graphql', () => {
  let dataDir: string;
  let store: ConfigStore;
  let database: Database;
  let manager: GatewayManager;
  let token: string;
  let auth: Auth;
  let app: BuiltApp['app'];

  beforeAll(async () => {
    database = await createTestDb();
  });

  afterAll(() => database.close());

  beforeEach(async () => {
    delete process.env.MCP_ROUTER_TOKEN;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    dataDir = await mkdtemp(path.join(tmpdir(), 'mcp-router-app-'));
    await resetTestDb(database);
    store = await createTestStore(database, dataDir);
    auth = createTestAuth(database.db);
    token = await mintTestKey(database.db, auth);
    manager = new GatewayManager(() => store.getSettings());
    await manager.reconcile(store.getServers());
    ({ app } = createApp({
      db: database.db,
      auth,
      store,
      manager,
      appDistDir: path.join(dataDir, 'no-such-dist'),
    }));
  });

  afterEach(async () => {
    await manager.stopAll();
    await rm(dataDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  const authed = (req: request.Test) => req.set('Authorization', `Bearer ${token}`);

  /**
   * Posts one operation to /graphql with the token.
   *
   * @param query - The operation.
   * @param [variables] - Its variables.
   * @returns The answer's body: `data`, and `errors` when it was refused.
   */
  const gql = async (query: string, variables?: Record<string, unknown>) =>
    (await authed(request(app).post('/graphql')).send({ query, variables })).body;

  /** Saves `HOSTED` and has the gateway take it in. */
  const addHosted = async () => {
    await store.saveServer(HOSTED);
    await manager.reconcile(store.getServers(), store.getWorkspaces());
  };

  it('requires a credential on /graphql and /mcp, and serves no /api', async () => {
    const anonymous = await request(app).post('/graphql').send({ query: '{ routerStatus { version } }' });
    expect(anonymous.body.errors[0].extensions.code).toBe(ErrorCode.Unauthenticated);
    expect((await request(app).post('/mcp').send({})).status).toBe(HttpStatus.Unauthorized);
    expect((await authed(request(app).get('/api/servers'))).status).toBe(HttpStatus.NotFound);
  });

  it('refuses a body over the cap on /graphql, /mcp and /admin/mcp', async () => {
    const body = overTheCap();
    for (const door of ['/graphql', '/mcp', '/admin/mcp']) {
      const res = await authed(request(app).post(door)).set('content-type', 'application/json').send(body);
      expect(res.status, door).toBe(HttpStatus.PayloadTooLarge);
    }
  });

  it('answers /healthz without a token', async () => {
    const res = await request(app).get('/healthz');
    expect(res.status).toBe(HttpStatus.Ok);
    expect(res.body).toEqual({ ok: true, version: SERVER_VERSION });
  });

  it('answers /healthz with 503, and no reason, when Postgres does not answer', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const execute = vi.spyOn(database.db, 'execute').mockRejectedValueOnce(new Error('connect ECONNREFUSED db.lan'));
    const res = await request(app).get('/healthz');
    expect(res.status).toBe(HttpStatus.ServiceUnavailable);
    expect(res.body).toEqual({ ok: false, version: SERVER_VERSION });
    expect(error).toHaveBeenCalled();
    execute.mockRestore();
    error.mockRestore();
  });

  it('reports router status', async () => {
    const { data } = await gql('{ routerStatus { version serverCount runningCount } }');
    expect(data.routerStatus).toEqual({ version: SERVER_VERSION, serverCount: 0, runningCount: 0 });
  });

  it('stops serving a server on /mcp once it is disabled', async () => {
    await addHosted();
    const { errors } = await gql(
      `mutation { updateServer(id: "${serverIdOf(store, 'hosted')}", input: { enabled: false }) { enabled } }`,
    );
    expect(errors).toBeUndefined();
    expect((await authed(request(app).post('/mcp/hosted')).send({})).status).toBe(HttpStatus.NotFound);
    expect((await authed(request(app).post('/mcp/nope')).send({})).status).toBe(HttpStatus.NotFound);
  });

  it('passes a connect failure and its backoff through with distinct codes', async () => {
    // Written straight to the store: installServer installs, and this one is a hand-written child that only has to fail.
    await store.saveServer(
      serverConfigSchema.parse({
        name: 'boom',
        source: { type: 'npm', package: 'none' },
        transport: {
          type: 'stdio',
          command: process.execPath,
          args: ['-e', "console.error('ModuleNotFoundError: no module named x'); process.exit(1)"],
        },
      }),
    );
    await manager.reconcile(store.getServers());

    // A tried-and-failed connect carries the child's own stderr; the next one, still inside the crash backoff, is
    // UNAVAILABLE. They must not collapse: "try again later" and "it is broken" are different answers.
    const failed = await gql(`{ serverTools(id: "${serverIdOf(store, 'boom')}") { name } }`);
    expect(failed.errors[0].extensions.code).toBe(ErrorCode.UpstreamFailed);
    expect(failed.errors[0].extensions.detail).toContain('ModuleNotFoundError: no module named x');

    const backedOff = await gql(`{ serverTools(id: "${serverIdOf(store, 'boom')}") { name } }`);
    expect(backedOff.errors[0].extensions.code).toBe(ErrorCode.Unavailable);
    expect(backedOff.errors[0].message).toMatch(/backed off/);
  });

  it('lists resources and prompts from a connected server, and none when it lacks them', async () => {
    await addHosted();
    stubDownstream(manager, {
      listResources: async () => ({ resources: [{ uri: 'file:///a.txt', name: 'A' }] }),
      listResourceTemplates: async () => ({ resourceTemplates: [{ uriTemplate: 'file:///{path}', name: 'Files' }] }),
      listPrompts: async () => ({ prompts: [{ name: 'greet', description: 'Say hi' }] }),
    });
    const listed = await gql(`{
      serverResources(id: "${serverIdOf(store, 'hosted')}") { resources { uri name } resourceTemplates { uriTemplate name } }
      serverPrompts(id: "${serverIdOf(store, 'hosted')}") { name description }
    }`);
    expect(listed.data).toEqual({
      serverResources: {
        resources: [{ uri: 'file:///a.txt', name: 'A' }],
        resourceTemplates: [{ uriTemplate: 'file:///{path}', name: 'Files' }],
      },
      serverPrompts: [{ name: 'greet', description: 'Say hi' }],
    });

    const unsupported = () =>
      Promise.reject(
        new SdkError(
          SdkErrorCode.CapabilityNotSupported,
          'Server does not support resources (required for resources/list)',
        ),
      );
    stubDownstream(manager, {
      listResources: unsupported,
      listResourceTemplates: unsupported,
      listPrompts: unsupported,
    });
    const empty = await gql(`{
      serverResources(id: "${serverIdOf(store, 'hosted')}") { resources { uri } resourceTemplates { uriTemplate } }
      serverPrompts(id: "${serverIdOf(store, 'hosted')}") { name }
    }`);
    expect(empty.data).toEqual({ serverResources: { resources: [], resourceTemplates: [] }, serverPrompts: [] });
  });

  it('reads a resource and gets a prompt for the UI, recording both to activity', async () => {
    await addHosted();
    const readResource = vi.fn(async ({ uri }: { uri: string }) => ({ contents: [{ uri, text: 'hello' }] }));
    const getPrompt = vi.fn(
      async ({ name, arguments: args }: { name: string; arguments?: Record<string, string> }) => ({
        description: `prompt ${name}`,
        messages: [{ role: 'user' as const, content: { type: 'text' as const, text: args?.topic ?? '' } }],
      }),
    );
    stubDownstream(manager, { readResource, getPrompt });

    const read = await gql(
      `mutation { readServerResource(id: "${serverIdOf(store, 'hosted')}", uri: "file:///a.txt") { contents } }`,
    );
    expect(read.data.readServerResource.contents[0]).toMatchObject({ uri: 'file:///a.txt', text: 'hello' });
    expect(readResource).toHaveBeenCalledWith(expect.objectContaining({ uri: 'file:///a.txt' }), expect.anything());

    const got = await gql(
      `mutation($args: JSON) { getServerPrompt(id: "${serverIdOf(store, 'hosted')}", prompt: "greet", arguments: $args) { description messages } }`,
      { args: { topic: 'weather' } },
    );
    expect(got.data.getServerPrompt.description).toBe('prompt greet');
    expect(getPrompt).toHaveBeenCalledWith(expect.objectContaining({ name: 'greet', arguments: { topic: 'weather' } }));

    // Both UI invocations land in the activity log, newest first.
    const entries = manager.getActivity(serverIdOf(store, 'hosted'));
    expect(entries.map((entry) => entry.method)).toEqual([McpMethod.PromptsGet, McpMethod.ResourcesRead]);
    expect(entries.every((entry) => entry.via === 'ui' && entry.ok)).toBe(true);
  });

  it('logs a UI call the manager refused, and one that waited on a connect', async () => {
    await addHosted();

    // A server that would not connect answers with the manager's own code.
    vi.spyOn(manager, 'withClient').mockRejectedValueOnce(
      httpUpstreamFailed('Failed to connect to server "hosted"', 'stderr tail'),
    );
    const refused = await gql(
      `mutation { callServerTool(id: "${serverIdOf(store, 'hosted')}", tool: "echo") { isError } }`,
    );
    expect(refused.errors[0].extensions.code).toBe(ErrorCode.UpstreamFailed);
    expect(manager.getActivity(serverIdOf(store, 'hosted'))).toMatchObject([
      {
        via: 'ui',
        method: McpMethod.ToolsCall,
        target: 'echo',
        ok: false,
        error: 'Failed to connect to server "hosted": stderr tail',
      },
    ]);

    // A cold server spends the start of the request connecting, and that wait is part of the call.
    const callTool = vi.fn(async () => ({ content: [] }));
    vi.spyOn(manager, 'withClient').mockImplementationOnce(async (_key, run) => {
      await new Promise((resolve) => setTimeout(resolve, 60));
      return run(fakeClient({ callTool }));
    });
    const slow = await gql(
      `mutation { callServerTool(id: "${serverIdOf(store, 'hosted')}", tool: "echo") { content isError } }`,
    );
    expect(slow.data.callServerTool).toEqual({ content: [], isError: false });
    expect(manager.getActivity(serverIdOf(store, 'hosted'))[0]?.durationMs).toBeGreaterThanOrEqual(50);
  });

  it('gates a workspace endpoint on its being enabled, and moves it with its slug', async () => {
    await addHosted();
    const { data } = await gql('{ servers { id } }');
    const members = [{ serverId: data.servers[0].id }];
    const save = async (input: Record<string, unknown>) =>
      (await gql('mutation($input: SaveWorkspaceInput!) { saveWorkspace(input: $input) { id slug } }', { input })).data
        .saveWorkspace;

    const created = await save({ name: 'Acme Backend', members });
    expect(created.slug).toBe('acme-backend');
    expect((await authed(request(app).post('/mcp/w/acme-backend')).send({})).status).not.toBe(HttpStatus.NotFound);

    await save({ id: created.id, name: 'Renamed', slug: 'renamed', members });
    expect(store.getWorkspaceBySlug('acme-backend')).toBeUndefined();
    expect((await authed(request(app).post('/mcp/w/acme-backend')).send({})).status).toBe(HttpStatus.NotFound);

    await save({ id: created.id, name: 'Renamed', slug: 'renamed', enabled: false, members });
    expect((await authed(request(app).post('/mcp/w/renamed')).send({})).status).toBe(HttpStatus.NotFound);
    expect(store.getWorkspaceBySlug('renamed')?.enabled).toBe(false);
  });

  it("runs a workspace's UI calls against the member's own instance, under its exposed name", async () => {
    await addHosted();
    await store.saveWorkspace({
      name: 'Team',
      slug: 'team',
      enabled: true,
      members: { [serverIdOf(store, 'hosted')]: { enabled: true } },
    });
    await manager.reconcile(store.getServers(), store.getWorkspaces());
    const memberKey = workspaceInstanceKey(workspaceIdOf(store, 'team'), serverIdOf(store, 'hosted'));

    const callTool = vi.fn(async () => ({ content: [{ type: 'text' as const, text: 'boom' }], isError: true }));
    const readResource = vi.fn(async () => {
      throw new Error('down');
    });
    const listTools = vi.fn(async () => ({ tools: [{ name: 'echo', inputSchema: { type: 'object' as const } }] }));
    stubDownstream(manager, { callTool, readResource, listTools });

    // The listing is namespaced, and its count belongs to the member's instance, not the base server.
    const tools = await gql(`{ workspaceTools(id: "${workspaceIdOf(store, 'team')}") { name } }`);
    expect(tools.data.workspaceTools).toEqual([{ name: 'hosted__echo' }]);
    expect(manager.status(memberKey)?.toolCount).toBe(1);
    expect(manager.status(serverIdOf(store, 'hosted'))?.toolCount).toBeUndefined();

    // A tool that resolves with isError is still an answer, and is logged as a failure with its text.
    const called = await gql(
      `mutation { callWorkspaceTool(id: "${workspaceIdOf(store, 'team')}", tool: "hosted__echo", arguments: { a: 1 }) { content isError } }`,
    );
    expect(called.data.callWorkspaceTool).toEqual({ content: [{ type: 'text', text: 'boom' }], isError: true });
    expect(callTool).toHaveBeenCalledWith(expect.objectContaining({ name: 'echo', arguments: { a: 1 } }));

    // A downstream that throws is UPSTREAM_FAILED, logged with the thrown message.
    const read = await gql(
      `mutation { readWorkspaceResource(id: "${workspaceIdOf(store, 'team')}", uri: "hosted__file:///a.txt") { contents } }`,
    );
    expect(read.errors[0].extensions.code).toBe(ErrorCode.UpstreamFailed);
    expect(readResource).toHaveBeenCalledWith(expect.objectContaining({ uri: 'file:///a.txt' }), expect.anything());

    // A name that resolves to no member is the caller's error, and is not logged anywhere.
    const unknown = await gql(
      `mutation { callWorkspaceTool(id: "${workspaceIdOf(store, 'team')}", tool: "ghost__echo") { isError } }`,
    );
    expect(unknown.errors[0].extensions.code).toBe(ErrorCode.BadUserInput);

    const activity = await gql(
      `{ workspaceActivity(id: "${workspaceIdOf(store, 'team')}") { via method target ok error } }`,
    );
    expect(activity.data.workspaceActivity).toMatchObject([
      { via: 'UI', method: McpMethod.ResourcesRead, target: 'file:///a.txt', ok: false, error: 'down' },
      { via: 'UI', method: McpMethod.ToolsCall, target: 'echo', ok: false, error: 'boom' },
    ]);
    expect(manager.getActivity(memberKey)).toHaveLength(2);
    expect(manager.getActivity(serverIdOf(store, 'hosted'))).toEqual([]);
  });
});

describe('the origin guard', () => {
  let dataDir: string;
  let store: ConfigStore;
  let database: Database;
  let manager: GatewayManager;
  let token: string;
  let auth: Auth;
  let app: BuiltApp['app'];

  beforeAll(async () => {
    database = await createTestDb();
  });

  afterAll(() => database.close());

  beforeEach(async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    dataDir = await mkdtemp(path.join(tmpdir(), 'mcp-router-origin-'));
    await resetTestDb(database);
    store = await createTestStore(database, dataDir);
    auth = createTestAuth(database.db);
    token = await mintTestKey(database.db, auth);
    manager = new GatewayManager(() => store.getSettings());
    ({ app } = createApp({
      db: database.db,
      auth,
      store,
      manager,
      appDistDir: path.join(dataDir, 'no-such-dist'),
    }));
  });

  afterEach(async () => {
    await manager.stopAll();
    await rm(dataDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('refuses a foreign origin on both MCP doors, before any credential is read', async () => {
    for (const door of ['/mcp', '/admin/mcp']) {
      // With a valid key: the guard answers first, so this is a 403, never the door's own answer.
      const withKey = await request(app)
        .post(door)
        .set('Origin', 'http://evil.com')
        .set('Authorization', `Bearer ${token}`)
        .send({});
      expect(withKey.status, door).toBe(HttpStatus.Forbidden);
      expect(withKey.body.code, door).toBe(ErrorCode.Forbidden);
      expect(withKey.body.error, door).toContain('evil.com');
      // Without one: a 401 here would mean the key check ran first.
      const anonymous = await request(app).post(door).set('Origin', 'http://evil.com').send({});
      expect(anonymous.status, door).toBe(HttpStatus.Forbidden);
      expect(anonymous.body.code, door).toBe(ErrorCode.Forbidden);
    }
  });

  it('passes a loopback origin through to the door', async () => {
    for (const door of ['/mcp', '/admin/mcp']) {
      const res = await request(app)
        .post(door)
        .set('Origin', 'http://localhost:6274')
        .set('Authorization', `Bearer ${token}`)
        .send({});
      // Whatever the door answers to an empty body is its business; the guard must not be the one answering.
      expect(res.status, door).not.toBe(HttpStatus.Forbidden);
    }
  });

  it('reads the allowlist on every request', async () => {
    await store.updateSettings({ allowedOrigins: ['https://mcp.example.com'] });
    const allowed = await request(app)
      .post('/mcp')
      .set('Origin', 'https://mcp.example.com')
      .set('Authorization', `Bearer ${token}`)
      .send({});
    expect(allowed.status).not.toBe(HttpStatus.Forbidden);
    const foreign = await request(app)
      .post('/mcp')
      .set('Origin', 'http://evil.com')
      .set('Authorization', `Bearer ${token}`)
      .send({});
    expect(foreign.status).toBe(HttpStatus.Forbidden);
  });
});

describe('the built web UI', () => {
  let dataDir: string;
  let database: Database;
  let manager: GatewayManager;
  let app: BuiltApp['app'];

  beforeAll(async () => {
    delete process.env.MCP_ROUTER_TOKEN;
    database = await createTestDb();
    dataDir = await mkdtemp(path.join(tmpdir(), 'mcp-router-spa-'));
    // Under a dot-folder, as in a checkout under .claude/: the fallback must not refuse it as a dotfile.
    const appDist = path.join(dataDir, '.checkout', 'dist');
    await mkdir(appDist, { recursive: true });
    await writeFile(path.join(appDist, 'index.html'), '<!doctype html><title>MCP Router</title>');
    const store = await createTestStore(database, dataDir);
    manager = new GatewayManager(() => store.getSettings());
    const auth = createTestAuth(database.db);
    ({ app } = createApp({ db: database.db, auth, store, manager, appDistDir: appDist }));
  });

  afterAll(async () => {
    await manager.stopAll();
    await rm(dataDir, { recursive: true, force: true });
    await database.close();
  });

  it("serves the UI's page for its own routes, /api included, and never for a backend path", async () => {
    for (const route of ['/', '/servers/docs', '/api/servers']) {
      const res = await request(app).get(route);
      expect(res.status).toBe(HttpStatus.Ok);
      expect(res.text).toContain('<title>MCP Router</title>');
    }
    for (const route of ['/graphql', '/admin/mcp', '/mcp', '/mcp/docs', '/oauth/callback']) {
      const res = await request(app).get(route);
      expect(res.text).not.toContain('<title>MCP Router</title>');
    }
  });
});

/** One issue, as the tools below answer it. */
const ISSUE_SCHEMA = { type: 'object', properties: { id: { type: 'number' } } };
/** A non-object `outputSchema` root answered with a list. `gateway/__tests__/proxy.test.ts` has its own copy. */
const LIST_SCHEMA = { type: 'array', items: ISSUE_SCHEMA };
/** A non-object `outputSchema` root answered with an object. */
const NULLABLE_SCHEMA = { anyOf: [ISSUE_SCHEMA, { type: 'null' }] };

describe('MCP session lifecycle', () => {
  let dataDir: string;
  let store: ConfigStore;
  let database: Database;
  let manager: GatewayManager;
  let token: string;
  let auth: Auth;
  let app: BuiltApp['app'];
  let closeSessions: BuiltApp['closeSessions'];
  let httpServer: ReturnType<typeof createServer>;
  let port: number;
  /** Stops a downstream a test started, after the manager that reaches it. */
  let cleanupRemote: (() => Promise<void>) | undefined;

  beforeAll(async () => {
    database = await createTestDb();
  });

  afterAll(() => database.close());

  beforeEach(async () => {
    delete process.env.MCP_ROUTER_TOKEN;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    dataDir = await mkdtemp(path.join(tmpdir(), 'mcp-router-session-'));
    await resetTestDb(database);
    store = await createTestStore(database, dataDir);
    auth = createTestAuth(database.db);
    token = await mintTestKey(database.db, auth);
    manager = new GatewayManager(() => store.getSettings());
    await manager.reconcile(store.getServers());
    ({ app, closeSessions } = createApp({
      db: database.db,
      auth,
      store,
      manager,
      appDistDir: path.join(dataDir, 'no-such-dist'),
    }));
    httpServer = createServer(app);
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    port = (httpServer.address() as AddressInfo).port;
  });

  afterEach(async () => {
    await closeSessions();
    httpServer.closeAllConnections();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    await manager.stopAll();
    await cleanupRemote?.();
    cleanupRemote = undefined;
    await rm(dataDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  const authed = (req: request.Test) => req.set('Authorization', `Bearer ${token}`);
  const asEventStream = (req: request.Test) => req.set('Accept', 'application/json, text/event-stream');

  /**
   * Connects a real SDK client to one of the router's endpoints, over its port.
   *
   * @param endpoint - The path, such as `/mcp`.
   * @param [options] - The era (2025 unless given), what the client declares, a `fetch` to send through, and the key
   * to send (the test's own unless given).
   * @returns The client and its transport.
   */
  const open = async (
    endpoint: string,
    options: { era?: ProtocolEra; capabilities?: ClientCapabilities; fetch?: FetchLike; key?: string } = {},
  ) => {
    const isModern = options.era === ProtocolEra.Modern;
    const client = new Client(
      { name: 'test-client', version: '1.0.0' },
      {
        capabilities: options.capabilities,
        versionNegotiation: { mode: isModern ? { pin: MODERN_PROTOCOL_VERSION } : 'legacy' },
      },
    );
    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}${endpoint}`), {
      requestInit: { headers: { Authorization: `Bearer ${options.key ?? token}` } },
      fetch: options.fetch,
    });
    await client.connect(transport);
    return { client, transport };
  };

  for (const era of [ProtocolEra.Modern, ProtocolEra.Legacy]) {
    it(`binds a session handle to the API key that opened it, for a ${era} client`, async () => {
      const remote = await serveStateful();
      cleanupRemote = () => remote.close();
      await store.saveServer({
        name: 'browser',
        source: { type: 'remote' },
        transport: { type: 'streamable-http', url: remote.url, headers: {} },
        enabled: true,
        env: {},
        envMeta: {},
        isolation: ISOLATION_HANDLE,
        forwardCaller: true,
        forwardHeaders: [],
      });
      await manager.reconcile(store.getServers(), store.getWorkspaces());
      const owner = await open('/mcp/browser', { era });
      const other = await open('/mcp/browser', { era, key: await mintTestKey(database.db, auth, 'other agent') });
      try {
        const opened = await owner.client.callTool({ name: OPEN_SESSION_TOOL, arguments: {} });
        const handle = (opened.structuredContent as Record<string, unknown> | undefined)?.[SESSION_HANDLE_ARG];
        await owner.client.callTool({ name: 'remember', arguments: { value: 'mine', [SESSION_HANDLE_ARG]: handle } });

        const taken = await other.client.callTool({ name: 'recall', arguments: { [SESSION_HANDLE_ARG]: handle } });
        const own = await owner.client.callTool({ name: 'recall', arguments: { [SESSION_HANDLE_ARG]: handle } });

        expect(taken.isError).toBe(true);
        expect(own.content).toEqual([{ type: 'text', text: 'mine' }]);
      } finally {
        await Promise.all([owner.client.close(), other.client.close()]);
      }
    });
  }

  for (const era of [ProtocolEra.Modern, ProtocolEra.Legacy]) {
    it(`serves the aggregate to a ${era} client, with every surface it can relay`, async () => {
      const { client, transport } = await open('/mcp', { era });
      try {
        // A 2025 client's initialize mints a session; a 2026-07-28 client has none.
        expect(Boolean(transport.sessionId)).toBe(era === ProtocolEra.Legacy);
        expect(client.getServerCapabilities()).toMatchObject({
          tools: { listChanged: true },
          resources: { subscribe: true, listChanged: true },
          prompts: { listChanged: true },
          completions: {},
        });
        // No servers installed → the aggregate lists nothing.
        expect((await client.listTools()).tools).toEqual([]);
      } finally {
        await client.close();
      }
    });
  }

  it('ends every session, and the stream its client holds, when shutdown cuts off', async () => {
    const { client } = await open('/mcp');
    try {
      await closeSessions();
      // The session is gone, so the client's next request on it is refused.
      await expect(client.listTools()).rejects.toThrow();
    } finally {
      await client.close();
    }
  });

  for (const era of [ProtocolEra.Modern, ProtocolEra.Legacy]) {
    it(`serves a downstream server's own instructions to a ${era} client, 1:1 and merged into the aggregate`, async () => {
      await store.saveServer(
        serverConfigSchema.parse({
          name: 'echo',
          source: { type: 'npm', package: 'none' },
          transport: {
            type: 'stdio',
            command: process.execPath,
            args: [path.join(import.meta.dirname, '../../gateway/__tests__/fixtures/echo-server.ts')],
          },
        }),
      );
      await manager.reconcile(store.getServers(), store.getWorkspaces());
      // A 2025 session connects the child during its own initialize; a 2026-07-28 request reads the last handshake,
      // so the server has said what it says before either is asked.
      await manager.getClient(serverIdOf(store, 'echo'));

      const direct = await open('/mcp/echo', { era });
      const aggregate = await open('/mcp', { era });
      try {
        expect(direct.client.getInstructions()).toBe(ECHO_INSTRUCTIONS);

        // The aggregate reads what has already been said rather than spawning every member to ask.
        expect(aggregate.client.getInstructions()).toContain('## echo');
        expect(aggregate.client.getInstructions()).toContain(ECHO_INSTRUCTIONS);
        // ...along with the one thing no member can know: its names are prefixed here.
        expect(aggregate.client.getInstructions()).toContain('`<server>__`');

        // The fixture serves tools and nothing else, so a client is not invited to ask it for resources or to
        // subscribe to them.
        expect(direct.client.getServerCapabilities()).toMatchObject({ tools: { listChanged: true } });
        expect(direct.client.getServerCapabilities()?.resources).toBeUndefined();
        // The aggregate has not connected anything to ask, so it keeps the union of what any member might support.
        expect(aggregate.client.getServerCapabilities()).toMatchObject({
          resources: { subscribe: true, listChanged: true },
        });
      } finally {
        await Promise.all([direct.client.close(), aggregate.client.close()]);
      }
    });
  }

  it('connects the child during a 2025 initialize on the 1:1 endpoint, so a cold session has its guidance', async () => {
    await store.saveServer(
      serverConfigSchema.parse({
        name: 'echo',
        source: { type: 'npm', package: 'none' },
        transport: {
          type: 'stdio',
          command: process.execPath,
          args: [path.join(import.meta.dirname, '../../gateway/__tests__/fixtures/echo-server.ts')],
        },
      }),
    );
    await manager.reconcile(store.getServers(), store.getWorkspaces());

    const direct = await open('/mcp/echo');
    try {
      expect(direct.client.getInstructions()).toBe(ECHO_INSTRUCTIONS);
    } finally {
      await direct.client.close();
    }
  });

  describe('relaying a downstream through the aggregate', () => {
    beforeEach(async () => {
      await store.saveServer(
        serverConfigSchema.parse({
          name: 'relay',
          source: { type: 'npm', package: 'none' },
          transport: {
            type: 'stdio',
            command: process.execPath,
            args: [path.join(import.meta.dirname, '../../gateway/__tests__/fixtures/relay-server.ts')],
          },
        }),
      );
      await manager.reconcile(store.getServers(), store.getWorkspaces());
    });

    /** The one text block a relay tool answers with, parsed. */
    const answerOf = (result: Awaited<ReturnType<Client['callTool']>>): unknown => {
      const [block] = result.content as Array<{ text: string }>;
      return JSON.parse(block?.text ?? 'null');
    };

    /** What the downstream's one connection is subscribed to, asked of the child itself. */
    const subscriptions = async (client: Client): Promise<string[]> => {
      const result = await client.callTool({ name: 'relay__subscriptions', arguments: {} });
      const [block] = result.content as Array<{ text: string }>;
      return JSON.parse(block?.text ?? '[]');
    };

    for (const era of [ProtocolEra.Modern, ProtocolEra.Legacy]) {
      it(`relays the downstream's progress to a ${era} caller, under the caller's token`, async () => {
        const { client } = await open('/mcp', { era });
        try {
          const seen: number[] = [];
          // Tied to the caller's own request, so it rides that request's stream: no GET stream to wait for.
          const result = await client.callTool(
            { name: 'relay__progress', arguments: {} },
            { onprogress: ({ progress }) => seen.push(progress) },
          );
          expect(result.content).toEqual([{ type: 'text', text: 'done' }]);
          await vi.waitFor(() => expect(seen).toEqual([1, 2]));
        } finally {
          await client.close();
        }
      });

      it(`relays a downstream's log line to the ${era} request that caused it, and to no other session`, async () => {
        const first = await open('/mcp', { era });
        const second = await open('/mcp');
        const heard: Record<'first' | 'second', unknown[]> = { first: [], second: [] };
        first.client.setNotificationHandler('notifications/message', (n) => {
          heard.first.push(n.params.data);
        });
        second.client.setNotificationHandler('notifications/message', (n) => {
          heard.second.push(n.params.data);
        });
        try {
          await first.client.callTool({ name: 'relay__log', arguments: {} });
          await vi.waitFor(() => expect(heard.first).toEqual(['working']));
          await new Promise((resolve) => setTimeout(resolve, 100));
          expect(heard.second).toEqual([]);
        } finally {
          await Promise.all([first.client.close(), second.client.close()]);
        }
      });

      it(`hands out resource links the aggregate can read back, to a ${era} client`, async () => {
        const { client } = await open('/mcp', { era });
        try {
          const result = await client.callTool({ name: 'relay__link', arguments: {} });
          expect(result.content).toEqual([{ type: 'resource_link', uri: 'relay__relay://note', name: 'note' }]);
          const read = await client.readResource({ uri: 'relay__relay://note' });
          expect(read.contents).toEqual([{ uri: 'relay://note', text: 'hello' }]);
        } finally {
          await client.close();
        }
      });
    }

    it("puts a downstream's question to the session whose call asked it, and hands its answer back", async () => {
      const { client } = await open('/mcp', { capabilities: { elicitation: {} } });
      const asked: string[] = [];
      client.setRequestHandler('elicitation/create', async (req) => {
        asked.push(req.params.message);
        return { action: 'accept', content: { name: 'tester' } };
      });
      try {
        // Straight after connect, with no wait for the GET stream the question goes out on: a question that
        // gets there first is held for it.
        const result = await client.callTool({ name: 'relay__ask', arguments: {} });
        expect(answerOf(result)).toEqual({ action: 'accept', content: { name: 'tester' } });
        expect(asked).toEqual(['Who is asking?']);
      } finally {
        await client.close();
      }
    });

    it("holds a downstream's question back until the asking session's GET stream is open", async () => {
      // The client's GET is kept from the router until the call is well under way, so the question is asked while
      // the session has no stream to put it on — the order a slow network or a loaded machine gives a client whose
      // first call races its stream. Dropped, it would leave the call waiting out its timeout.
      let releaseStream = () => {};
      const held = new Promise<void>((resolve) => {
        releaseStream = resolve;
      });
      const holdingGet: FetchLike = async (url, init) => {
        if (init?.method === 'GET') {
          await held;
        }
        return fetch(url, init);
      };
      const { client } = await open('/mcp', { capabilities: { elicitation: {} }, fetch: holdingGet });
      client.setRequestHandler('elicitation/create', async () => ({ action: 'accept', content: { name: 'tester' } }));
      try {
        const call = client.callTool({ name: 'relay__ask', arguments: {} });
        await new Promise((resolve) => setTimeout(resolve, 200));
        releaseStream();
        expect(answerOf(await call)).toEqual({ action: 'accept', content: { name: 'tester' } });
      } finally {
        releaseStream();
        await client.close();
      }
    });

    it("declines a downstream's question for a session whose client cannot answer one", async () => {
      const { client } = await open('/mcp');
      try {
        const result = await client.callTool({ name: 'relay__ask', arguments: {} });
        expect(answerOf(result)).toEqual({ action: 'decline' });
      } finally {
        await client.close();
      }
    });

    it("declines a downstream's question for a 2026-07-28 request, which has no session to ask through", async () => {
      const { client } = await open('/mcp', { era: ProtocolEra.Modern, capabilities: { elicitation: {} } });
      try {
        const result = await client.callTool({ name: 'relay__ask', arguments: {} });
        expect(answerOf(result)).toEqual({ action: 'decline' });
      } finally {
        await client.close();
      }
    });

    it("keeps one session's subscription when another unsubscribes, and ends it when the last one closes", async () => {
      const first = await open('/mcp');
      const second = await open('/mcp');
      try {
        await first.client.subscribeResource({ uri: 'relay__relay://note' });
        await second.client.subscribeResource({ uri: 'relay__relay://note' });
        await first.client.unsubscribeResource({ uri: 'relay__relay://note' });
        expect(await subscriptions(first.client)).toEqual(['relay://note']);

        // Ending the session is letting go: the downstream is told once nobody is left.
        await second.transport.terminateSession();
        await vi.waitFor(async () => expect(await subscriptions(first.client)).toEqual([]));
      } finally {
        await Promise.all([first.client.close(), second.client.close()]);
      }
    });
  });

  it('rejects a 2025 non-initialize request that carries no session id', async () => {
    const res = await asEventStream(authed(request(app).post('/mcp'))).send({
      jsonrpc: '2.0',
      id: 1,
      method: McpMethod.ToolsList,
    });
    expect(res.status).toBe(HttpStatus.BadRequest);
  });

  it('404s a request bearing an unknown or expired session id', async () => {
    const res = await asEventStream(authed(request(app).post('/mcp')))
      .set('mcp-session-id', 'does-not-exist')
      .send({ jsonrpc: '2.0', id: 1, method: McpMethod.ToolsList });
    expect(res.status).toBe(HttpStatus.NotFound);
  });

  const initBody = {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: LEGACY_PROTOCOL_VERSIONS[0],
      capabilities: {},
      clientInfo: { name: 'test', version: '1.0.0' },
    },
  };

  /**
   * Mints a session over HTTP.
   *
   * @param [expected] - The status the initialize is answered with.
   * @returns Its id from the response header, when one was minted.
   */
  const initSession = async (expected: number = HttpStatus.Ok): Promise<string> => {
    const res = await asEventStream(authed(request(app).post('/mcp'))).send(initBody);
    expect(res.status).toBe(expected);
    return res.headers['mcp-session-id'] as string;
  };

  /** A follow-up call on a session; 200 while live, 404 once the router has reclaimed it. */
  const listWithSession = (id: string) =>
    asEventStream(authed(request(app).post('/mcp')))
      .set('mcp-session-id', id)
      .send({ jsonrpc: '2.0', id: 2, method: McpMethod.ToolsList });

  it('picks up a workspace member added after the session was initialized', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    // Unreachable on purpose: the fan-out can't connect, and records that failure
    // under the member's workspace instance — which is the observable proving the
    // member was in the session's member set at all.
    await store.saveServer({
      name: 'unreachable',
      source: { type: 'remote' },
      transport: { type: 'streamable-http', url: 'http://127.0.0.1:1/mcp', headers: {} },
      enabled: true,
      env: {},
      envMeta: {},
      isolation: 'shared',
      forwardCaller: true,
      forwardHeaders: [],
    });
    await store.saveWorkspace({ name: 'Later', slug: 'later', enabled: true, members: {} });
    await manager.reconcile(store.getServers(), store.getWorkspaces());

    const { client } = await open('/mcp/w/later');
    try {
      expect((await client.listTools()).tools).toEqual([]);
      expect(
        manager.getActivity(workspaceInstanceKey(workspaceIdOf(store, 'later'), serverIdOf(store, 'unreachable'))),
      ).toEqual([]);

      // Add the member mid-session, as an edit through the UI or the config file would.
      await store.saveWorkspace({
        name: 'Later',
        slug: 'later',
        enabled: true,
        members: { [serverIdOf(store, 'unreachable')]: { enabled: true } },
      });
      await manager.reconcile(store.getServers(), store.getWorkspaces());

      expect((await client.listTools()).tools).toEqual([]);
      expect(
        manager.getActivity(workspaceInstanceKey(workspaceIdOf(store, 'later'), serverIdOf(store, 'unreachable'))),
      ).toMatchObject([{ method: McpMethod.ToolsList, via: CallVia.Aggregate, ok: false }]);
    } finally {
      await client.close();
    }
  });

  describe('a workspace tool with a non-object outputSchema', () => {
    beforeEach(async () => {
      const remote = await serveRemote((server) => {
        server.registerTool('issues', { outputSchema: fromJsonSchema(LIST_SCHEMA) }, () => ({
          content: [],
          structuredContent: [{ id: 1 }, { id: 2 }],
        }));
        server.registerTool('latest_issue', { outputSchema: fromJsonSchema(NULLABLE_SCHEMA) }, () => ({
          content: [],
          structuredContent: { id: 2 },
        }));
      });
      cleanupRemote = () => remote.close();
      await store.saveServer({
        name: 'github',
        source: { type: SourceType.Remote },
        transport: { type: TRANSPORT_STREAMABLE_HTTP, url: remote.url, headers: {} },
        enabled: true,
        env: {},
        envMeta: {},
        isolation: ISOLATION_SHARED,
        forwardCaller: true,
        forwardHeaders: [],
      });
      await store.saveWorkspace({
        name: 'Team',
        slug: 'team',
        enabled: true,
        members: { [serverIdOf(store, 'github')]: { enabled: true } },
      });
      await manager.reconcile(store.getServers(), store.getWorkspaces());
    });

    // mcp-host wraps a list for a 2025 client even without the listed schema; an object it wraps only with it.
    it.each([
      {
        era: ProtocolEra.Modern,
        tool: 'github__issues',
        outputSchema: LIST_SCHEMA,
        structuredContent: [{ id: 1 }, { id: 2 }],
      },
      {
        era: ProtocolEra.Modern,
        tool: 'github__latest_issue',
        outputSchema: NULLABLE_SCHEMA,
        structuredContent: { id: 2 },
      },
      {
        era: ProtocolEra.Legacy,
        tool: 'github__issues',
        outputSchema: { type: 'object', properties: { result: LIST_SCHEMA }, required: ['result'] },
        structuredContent: { result: [{ id: 1 }, { id: 2 }] },
      },
      {
        era: ProtocolEra.Legacy,
        tool: 'github__latest_issue',
        outputSchema: { type: 'object', properties: { result: NULLABLE_SCHEMA }, required: ['result'] },
        structuredContent: { result: { id: 2 } },
      },
    ])('is listed and answered in the shape a $era client can validate: $tool', async (expected) => {
      const { client } = await open('/mcp/w/team', { era: expected.era });
      try {
        const { tools } = await client.listTools();
        const result = await client.callTool({ name: expected.tool, arguments: {} });

        expect(tools.find((tool) => tool.name === expected.tool)).toMatchObject({
          outputSchema: expected.outputSchema,
        });
        expect(result.structuredContent).toEqual(expected.structuredContent);
      } finally {
        await client.close();
      }
    });
  });

  it('reclaims a session left idle past the configured TTL', async () => {
    await store.updateSettings({ sessionIdleTimeoutMs: 300 });
    const id = await initSession();
    expect((await listWithSession(id)).status).toBe(HttpStatus.Ok);
    await vi.waitFor(async () => expect((await listWithSession(id)).status).toBe(HttpStatus.NotFound), {
      timeout: 5_000,
      interval: 400,
    });
  });

  it('keeps a session whose client is holding its SSE stream open, however long since it last called', async () => {
    await store.updateSettings({ sessionIdleTimeoutMs: 300 });
    const stream = new AbortController();
    try {
      const id = await initSession();
      // What an SDK client does right after initialize, and holds for the life of the connection. Not awaited: mcp-host
      // sends the stream's headers with its first event, which may be the keep-alive some seconds on.
      const sse = fetch(`http://127.0.0.1:${port}/mcp`, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'text/event-stream', 'mcp-session-id': id },
        signal: stream.signal,
      }).catch(() => undefined);

      // A long lull between tool calls, with the stream still open: the client is still here.
      await new Promise((resolve) => setTimeout(resolve, 800));
      expect((await listWithSession(id)).status).toBe(HttpStatus.Ok);
      stream.abort();
      await sse;
    } finally {
      stream.abort();
    }
  });

  it('refuses a new session once the cap is reached, and keeps the ones it has', async () => {
    await store.updateSettings({ maxSessions: 1 });
    const first = await initSession();
    await initSession(HttpStatus.ServiceUnavailable);
    expect((await listWithSession(first)).status).toBe(HttpStatus.Ok);
  });

  it('applies an edited cap to the sessions that start after it, and keeps the ones started before', async () => {
    const before = await initSession();
    await store.updateSettings({ maxSessions: 1 });
    const after = await initSession();
    await initSession(HttpStatus.ServiceUnavailable);
    expect((await listWithSession(before)).status).toBe(HttpStatus.Ok);
    expect((await listWithSession(after)).status).toBe(HttpStatus.Ok);
  });

  it("relays a downstream notification only to the endpoints that expose its instance, under that endpoint's names", async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await store.saveServer({
      name: 'alpha',
      source: { type: 'remote' },
      transport: { type: 'streamable-http', url: 'http://127.0.0.1:1/mcp', headers: {} },
      enabled: true,
      env: {},
      envMeta: {},
      isolation: 'shared',
      forwardCaller: true,
      forwardHeaders: [],
    });
    await store.saveWorkspace({
      name: 'Team',
      slug: 'team',
      enabled: true,
      members: { [serverIdOf(store, 'alpha')]: { enabled: true } },
    });
    await manager.reconcile(store.getServers(), store.getWorkspaces());

    // Stand in for the pool: every endpoint subscribes, and every endpoint hears every instance.
    const listeners: Parameters<GatewayManager['onNotification']>[0][] = [];
    vi.spyOn(manager, 'onNotification').mockImplementation((listener) => {
      listeners.push(listener);
      return () => {};
    });
    const emit = (key: string, uri: string) => {
      for (const listener of listeners) {
        listener(key, { method: 'notifications/resources/updated', params: { uri } });
      }
    };

    const clients: Client[] = [];
    const connect = async (endpoint: string): Promise<Set<unknown>> => {
      const uris = new Set<unknown>();
      const { client } = await open(endpoint);
      client.fallbackNotificationHandler = async (notification) => {
        uris.add(notification.params?.uri);
      };
      clients.push(client);
      return uris;
    };
    try {
      const aggregate = await connect('/mcp');
      const workspace = await connect('/mcp/w/team');
      const direct = await connect('/mcp/alpha');

      // Re-emitted until each stream is open: a notification sent before a client's GET lands is dropped.
      await vi.waitFor(() => {
        emit(serverIdOf(store, 'alpha'), 'file:///base');
        emit(workspaceInstanceKey(workspaceIdOf(store, 'team'), serverIdOf(store, 'alpha')), 'file:///member');
        expect(aggregate.size).toBeGreaterThan(0);
        expect(workspace.size).toBeGreaterThan(0);
        expect(direct.size).toBeGreaterThan(0);
      });

      expect([...aggregate]).toEqual(['alpha__file:///base']);
      expect([...workspace]).toEqual(['alpha__file:///member']);
      expect([...direct]).toEqual(['file:///base']);
    } finally {
      await Promise.all(clients.map((client) => client.close()));
    }
  });
});
