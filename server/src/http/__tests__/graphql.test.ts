import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { BOTH_ERAS, type Client } from '@cubicecho/mcp-host/testing';
import { OPERATION_LIMIT_DEFAULTS } from '@cubicecho/server-kit/graphql';
import { checkMcpBudget } from '@cubicecho/server-kit/testing';
import { ErrorCode, HttpStatus } from '@mcp-router/shared';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestAuth, mintTestKey, signInTestOperator } from '../../auth/__tests__/test-auth.ts';
import type { Auth } from '../../auth/better-auth.ts';
import { createKey } from '../../auth/keys.ts';
import type { ConfigStore } from '../../config/store.ts';
import { createTestDb, createTestStore } from '../../db/__tests__/test-db.ts';
import type { Database } from '../../db/client.ts';
import { GatewayManager } from '../../gateway/manager.ts';
import { reconcileOnChange } from '../../gateway/reconcile.ts';
import { ADMIN_TOOLS } from '../../graphql/admin-mcp.ts';
import { ADMIN_MCP_PATH, type BuiltApp, createApp } from '../app.ts';

/** A well-formed id no server has. */
const UNKNOWN_SERVER_ID = '00000000-0000-4000-8000-000000000001';

const { maxDepth, maxAliases, maxPageSize } = OPERATION_LIMIT_DEFAULTS;

describe('/graphql and /admin/mcp', () => {
  let database: Database;
  let dataDir: string;
  let store: ConfigStore;
  let manager: GatewayManager;
  let token: string;
  let auth: Auth;
  let app: BuiltApp['app'];

  beforeAll(async () => {
    delete process.env.MCP_ROUTER_TOKEN;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    database = await createTestDb();
    dataDir = await mkdtemp(path.join(tmpdir(), 'mcp-router-graphql-http-'));
    store = await createTestStore(database, dataDir);
    auth = createTestAuth(database.db);
    token = await mintTestKey(database.db, auth);
    manager = new GatewayManager(() => store.getSettings());
    reconcileOnChange({ store, manager });
    ({ app } = createApp({
      db: database.db,
      auth,
      store,
      manager,
      appDistDir: path.join(dataDir, 'no-such-dist'),
    }));
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await manager.stopAll();
    await rm(dataDir, { recursive: true, force: true });
    await database.close();
  });

  const post = (query: string) => request(app).post('/graphql').set('Authorization', `Bearer ${token}`).send({ query });

  it('refuses nobody on both doors: /graphql per field, /admin/mcp with a 401', async () => {
    const anonymous = await request(app).post('/graphql').send({ query: '{ routerStatus { version } }' });
    expect(anonymous.body.errors[0].extensions.code).toBe(ErrorCode.Unauthenticated);
    expect((await request(app).post(ADMIN_MCP_PATH).send({})).status).toBe(HttpStatus.Unauthorized);
  });

  it('answers a query with the token', async () => {
    const res = await post('{ routerStatus { serverCount } }');
    expect(res.body).toEqual({ data: { routerStatus: { serverCount: 0 } } });
  });

  it('refuses a query deeper than maxDepth before running it', async () => {
    // Each level adds two to the depth, so maxDepth levels is well past the bound.
    const nest = (levels: number): string => (levels === 0 ? 'id' : `members { workspace { ${nest(levels - 1)} } }`);
    const res = await post(`{ workspaces { ${nest(maxDepth)} } }`);
    expect(res.body.errors[0].extensions.code).toBe(ErrorCode.QueryTooComplex);
    expect(res.body.data).toBeUndefined();
  });

  it('refuses a query with more aliases than maxAliases', async () => {
    const aliases = Array.from({ length: maxAliases + 1 }, (_, index) => `a${index}: routerStatus { version }`);
    const res = await post(`{ ${aliases.join(' ')} }`);
    expect(res.body.errors[0].extensions.code).toBe(ErrorCode.QueryTooComplex);
  });

  it('refuses a query whose cost is over maxCost', async () => {
    // A full page of workspaces times a full page of members each is far past maxCost.
    const res = await post(`{ workspaces(limit: ${maxPageSize}) { members(limit: ${maxPageSize}) { id } } }`);
    expect(res.body.errors[0].extensions.code).toBe(ErrorCode.QueryTooComplex);
  });

  it('prices a hand-written list at the page it asks for', async () => {
    // Eight fields a row: one full page fits under maxCost, three do not.
    const page = (alias: string) =>
      `${alias}: serverRuntimes(limit: ${maxPageSize}) { name state lastError pid toolCount callCount startedAt lastCalledAt }`;
    const one = await post(`{ ${page('a')} }`);
    expect(one.body.errors).toBeUndefined();
    const three = await post(`{ ${page('a')} ${page('b')} ${page('c')} }`);
    expect(three.body.errors[0].extensions.code).toBe(ErrorCode.QueryTooComplex);
  });

  it('refuses a page larger than maxPageSize', async () => {
    const res = await post(`{ servers(limit: ${maxPageSize + 1}) { id } }`);
    expect(res.body.errors[0].extensions.code).toBe('DRIZZLE_LIMIT_EXCEEDED');
  });

  for (const [era, connect] of BOTH_ERAS) {
    describe(`over MCP, ${era} era`, () => {
      let httpServer: Server;
      let client: Client;

      /** Connects to /admin/mcp with a key. */
      const connectWith = (key: string): Promise<Client> => {
        const { port } = httpServer.address() as AddressInfo;
        return connect(
          { fetch: (request) => fetch(request) },
          { url: `http://127.0.0.1:${port}${ADMIN_MCP_PATH}`, headers: { Authorization: `Bearer ${key}` } },
        );
      };

      beforeAll(async () => {
        httpServer = createServer(app);
        await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
        client = await connectWith(token);
      });

      afterAll(async () => {
        await client.close();
        httpServer.closeAllConnections();
        await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      });

      it('offers the listed tools', async () => {
        const { tools } = await client.listTools();
        expect(tools.length).toBe(ADMIN_TOOLS.length);
        expect(tools.filter(({ name }) => name.includes('regist'))).toEqual([]);
        expect(tools.find(({ name }) => name === 'servers')?.description).toMatch(/^Every installed MCP server/);
      });

      checkMcpBudget(async () => (await client.listTools()).tools);

      it("calls a tool with the operator's context", async () => {
        const result = await client.callTool({ name: 'router_status', arguments: {} });
        expect(result.isError).toBeFalsy();
        expect(JSON.stringify(result.content)).toContain('serverCount');
      });

      it('refuses the activity log to a key that may not manage servers', async () => {
        const { userId } = await signInTestOperator(database.db, auth);
        const { key } = await createKey(database.db, auth, {
          userId,
          name: 'plain',
          expiresInDays: null,
          canManage: false,
        });
        const plain = await connectWith(key);
        const call = { name: 'server_activity', arguments: { id: UNKNOWN_SERVER_ID } };

        const refused = await plain.callTool(call);
        const allowed = await client.callTool(call);
        await plain.close();

        expect(refused.isError).toBe(true);
        expect(JSON.stringify(refused.content)).toContain(ErrorCode.Forbidden);
        // The managing key gets past the permission, to a server that isn't there.
        expect(JSON.stringify(allowed.content)).toContain(ErrorCode.NotFound);
      });
    });
  }
});
