import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { assertInstanceName } from '@cubicecho/mcp-discovery/mdns';
import { HttpStatus, type ServerConfig } from '@mcp-router/shared';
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

/**
 * An enabled remote server.
 *
 * @param name - Its name.
 * @returns Its config.
 */
function remoteServer(name: string): ServerConfig {
  return {
    name,
    enabled: true,
    source: { type: 'remote' },
    transport: { type: 'streamable-http', url: `https://example.com/${name}/mcp`, headers: {} },
    env: {},
    envMeta: {},
    isolation: 'shared',
    forwardCaller: true,
    forwardHeaders: [],
  };
}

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
      isolation: 'shared',
      forwardCaller: true,
      forwardHeaders: [],
    });
    await store.saveServer({
      name: 'off',
      enabled: false,
      source: { type: 'remote' },
      transport: { type: 'streamable-http', url: 'https://example.com/mcp', headers: {} },
      env: {},
      envMeta: {},
      isolation: 'shared',
      forwardCaller: true,
      forwardHeaders: [],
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

  it('announces a dotted name as it goes on the wire, keeping it apart from the name it turns into', async () => {
    await store.saveServer(remoteServer('foo.bar'));
    await store.saveServer(remoteServer('foo-bar'));
    const names = routerDoors(store, 3000).map((door) => door.name);
    expect(names).toContain('MCP Router on nas: foo-bar');
    expect(names).toContainEqual(expect.stringMatching(/^MCP Router on nas: foo-bar #[0-9a-f]{6}$/));
    expect(new Set(names).size).toBe(names.length);
    const dotted = routerDoors(store, 3000).find((door) => door.path === '/mcp/foo.bar');
    expect(dotted?.name).toMatch(/ #[0-9a-f]{6}$/);
  });

  it('leaves a name alone when a dotted twin of it is added', async () => {
    await store.saveServer(remoteServer('foo-bar'));
    const before = routerDoors(store, 3000).find((door) => door.path === '/mcp/foo-bar')?.name;
    await store.saveServer(remoteServer('foo.bar'));
    expect(routerDoors(store, 3000).find((door) => door.path === '/mcp/foo-bar')?.name).toBe(before);
  });

  it('announces every door under a name that goes on the wire as it is', async () => {
    await store.saveServer(remoteServer('io.github.someone.a-server-with-a-rather-long-name'));
    await store.saveServer(remoteServer('io-github-someone-a-server-with-a-rather-long-name'));
    await store.saveWorkspace({ name: 'Dotted', slug: 'team.a', enabled: true, members: {} });
    await store.saveWorkspace({ name: 'Long', slug: `${'b'.repeat(60)}.c`, enabled: true, members: {} });
    const names = routerDoors(store, 3000).map((door) => door.name);
    for (const name of names) {
      expect(() => assertInstanceName(name)).not.toThrow();
    }
    expect(new Set(names).size).toBe(names.length);
  });

  it('no longer serves an AI Catalog or Server Cards', async () => {
    expect((await request(app).get('/.well-known/ai-catalog.json')).status).toBe(HttpStatus.NotFound);
    expect((await request(app).get('/mcp/server-card')).status).toBe(HttpStatus.Unauthorized);
  });

  it('keeps /mcp itself behind an API key', async () => {
    expect((await request(app).post('/mcp').send({})).status).toBe(HttpStatus.Unauthorized);
  });
});
