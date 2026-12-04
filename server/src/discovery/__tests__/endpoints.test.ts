import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { HttpStatus } from '@mcp-router/shared';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestAuth } from '../../auth/__tests__/test-auth.ts';
import type { Auth } from '../../auth/better-auth.ts';
import type { ConfigStore } from '../../config/store.ts';
import { createTestDb, createTestStore, resetTestDb } from '../../db/__tests__/test-db.ts';
import type { Database } from '../../db/client.ts';
import { GatewayManager } from '../../gateway/manager.ts';
import { type BuiltApp, createApp } from '../../http/app.ts';
import { routerDoors } from '../endpoints.ts';

describe('the doors the router announces', () => {
  let dataDir: string;
  let store: ConfigStore;
  let database: Database;
  let auth: Auth;
  let manager: GatewayManager;
  let app: BuiltApp['app'];

  beforeAll(async () => {
    database = await createTestDb();
  });

  afterAll(() => database.close());

  beforeEach(async () => {
    delete process.env.MCP_ROUTER_TOKEN;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    dataDir = await mkdtemp(path.join(tmpdir(), 'mcp-router-discovery-'));
    await resetTestDb(database);
    store = await createTestStore(database, dataDir);
    await store.updateSettings({ instanceId: 'nas' });
    await store.saveServer({
      name: 'context7',
      enabled: true,
      source: { type: 'registry', registry: 'official', serverName: 'io.github.upstash/context7' },
      transport: { type: 'streamable-http', url: 'https://mcp.context7.com/mcp', headers: {} },
      env: {},
      envMeta: {},
    });
    await store.saveServer({
      name: 'off',
      enabled: false,
      source: { type: 'remote' },
      transport: { type: 'streamable-http', url: 'https://example.com/mcp', headers: {} },
      env: {},
      envMeta: {},
    });
    await store.saveWorkspace({ name: 'Team', slug: 'team', enabled: true, members: {} });
    manager = new GatewayManager(() => store.getSettings());
    auth = createTestAuth(database.db);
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

  it('announces the aggregate, every enabled server and every enabled workspace, each asking for a key', () => {
    expect(routerDoors(store, 3000)).toEqual([
      { name: 'MCP Router on nas', port: 3000, path: '/mcp', requiredHeaders: ['Authorization'] },
      { name: 'MCP Router on nas: context7', port: 3000, path: '/mcp/context7', requiredHeaders: ['Authorization'] },
      { name: 'MCP Router on nas: w/team', port: 3000, path: '/mcp/w/team', requiredHeaders: ['Authorization'] },
    ]);
  });

  it('asks for no key while openMcp has opened the doors', async () => {
    vi.stubEnv('PUBLIC_URL', '');
    await store.updateSettings({ openMcp: true });
    expect(routerDoors(store, 3000).map((door) => door.requiredHeaders)).toEqual([[], [], []]);
    vi.unstubAllEnvs();
  });

  it('cuts a long name to one DNS label, keeping two long names apart', async () => {
    const slug = 'a'.repeat(60);
    await store.saveWorkspace({ name: 'Long', slug: `${slug}-1`, enabled: true, members: {} });
    await store.saveWorkspace({ name: 'Longer', slug: `${slug}-2`, enabled: true, members: {} });
    const names = routerDoors(store, 3000)
      .map((door) => door.name)
      .filter((name) => name.includes(slug.slice(0, 10)));
    expect(names).toHaveLength(2);
    expect(names.every((name) => Buffer.byteLength(name) <= 63)).toBe(true);
    expect(new Set(names).size).toBe(2);
  });

  it('no longer serves an AI Catalog or Server Cards', async () => {
    expect((await request(app).get('/.well-known/ai-catalog.json')).status).toBe(HttpStatus.NotFound);
    expect((await request(app).get('/mcp/server-card')).status).toBe(HttpStatus.Unauthorized);
  });

  it('keeps /mcp itself behind an API key', async () => {
    expect((await request(app).post('/mcp').send({})).status).toBe(HttpStatus.Unauthorized);
  });
});
