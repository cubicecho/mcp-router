import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ErrorCode, HttpStatus } from '@mcp-router/shared';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConfigStore } from '../../config/store.ts';
import { createTestDb, createTestStore, resetTestDb } from '../../db/__tests__/test-db.ts';
import type { Database } from '../../db/client.ts';
import { users } from '../../db/tables/users.ts';
import { GatewayManager } from '../../gateway/manager.ts';
import { type BuiltApp, createApp } from '../../http/app.ts';
import type { Auth } from '../better-auth.ts';
import { EnvironmentKeyChange, ImportedFrom, importToken, listKeys, syncEnvironmentKey } from '../keys.ts';
import { createTestAuth, signInTestOperator } from './test-auth.ts';

// MCP_ROUTER_API_KEY: the key an orchestrator such as ai-router manages the router with, set up with no one signed in.

/** A value as `openssl rand -hex 32` makes one. */
const ENV_KEY = '9c41e0b7d2a35f68e1c04b9a7d3f2e615a8c0d4b7e9f1a2c3d5e6f708192a3b4';
const OTHER_KEY = '0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f0';

const CREATE_WORKSPACE = 'mutation { createWorkspace(values: { name: "Work", slug: "work" }) { slug } }';
const KEYS = '{ apiKeys { id name canManage ownerEmail fromEnvironment } }';
const REVOKE_KEY = 'mutation ($id: UUID!) { revokeApiKey(id: $id) }';
const EDIT_SETTINGS =
  'mutation { updateSetting(where: { id: { eq: 1 } }, set: { lanAdvertise: true }) { lanAdvertise } }';

describe('the key MCP_ROUTER_API_KEY sets', () => {
  let database: Database;
  let dataDir: string;
  let store: ConfigStore;
  let manager: GatewayManager;
  let auth: Auth;
  let app: BuiltApp['app'];

  beforeAll(async () => {
    database = await createTestDb();
  });

  afterAll(() => database.close());

  beforeEach(async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    dataDir = await mkdtemp(path.join(tmpdir(), 'mcp-router-env-key-'));
    await resetTestDb(database);
    store = await createTestStore(database, dataDir);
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

  const gql = async (query: string, headers: Record<string, string>, variables?: Record<string, unknown>) =>
    (await request(app).post('/graphql').set(headers).send({ query, variables })).body;
  const withKey = (key: string) => ({ 'x-api-key': key });
  const allKeys = () => listKeys(database.db, { userId: '', isAdmin: true });

  it('manages servers and workspaces on a router no one has set up', async () => {
    expect(await syncEnvironmentKey(database.db, ENV_KEY)).toBe(EnvironmentKeyChange.Created);
    expect(await database.db.select().from(users)).toEqual([]);
    const created = await gql(CREATE_WORKSPACE, withKey(ENV_KEY));
    expect(created).toEqual({ data: { createWorkspace: { slug: 'work' } } });
    // As ai-router sends it, and as an MCP client does.
    const bearer = await gql('{ workspaces { slug } }', { Authorization: `Bearer ${ENV_KEY}` });
    expect(bearer).toEqual({ data: { workspaces: [{ slug: 'work' }] } });
    expect((await request(app).post('/mcp').set(withKey(ENV_KEY)).send({})).status).not.toBe(HttpStatus.Unauthorized);
  });

  it('answers introspection, which ai-router pulls its schema with', async () => {
    await syncEnvironmentKey(database.db, ENV_KEY);
    const { data } = await gql('{ __schema { queryType { name } } }', withKey(ENV_KEY));
    expect(data).toEqual({ __schema: { queryType: { name: 'Query' } } });
  });

  it('stays out of settings and keys, which are for people', async () => {
    await syncEnvironmentKey(database.db, ENV_KEY);
    expect((await gql(EDIT_SETTINGS, withKey(ENV_KEY))).errors[0].extensions.code).toBe(ErrorCode.Forbidden);
    expect((await gql(KEYS, withKey(ENV_KEY))).errors[0].extensions.code).toBe(ErrorCode.Forbidden);
  });

  it('is made once however often the router boots', async () => {
    await syncEnvironmentKey(database.db, ENV_KEY);
    expect(await syncEnvironmentKey(database.db, ENV_KEY)).toBe(EnvironmentKeyChange.Unchanged);
    expect(await allKeys()).toEqual([
      expect.objectContaining({
        name: 'MCP_ROUTER_API_KEY',
        start: ENV_KEY.slice(0, 6),
        importedFrom: ImportedFrom.AdminEnv,
        canManage: true,
        ownerEmail: null,
        fromEnvironment: true,
      }),
    ]);
  });

  it('is replaced when the variable changes, so the old value stops working', async () => {
    await syncEnvironmentKey(database.db, ENV_KEY);
    expect(await syncEnvironmentKey(database.db, OTHER_KEY)).toBe(EnvironmentKeyChange.Replaced);
    expect((await gql(CREATE_WORKSPACE, withKey(ENV_KEY))).errors[0].extensions.code).toBe(ErrorCode.Unauthenticated);
    expect((await gql(CREATE_WORKSPACE, withKey(OTHER_KEY))).data).toEqual({ createWorkspace: { slug: 'work' } });
    expect(await allKeys()).toHaveLength(1);
  });

  it('is removed when the variable is unset', async () => {
    await syncEnvironmentKey(database.db, ENV_KEY);
    expect(await syncEnvironmentKey(database.db, undefined)).toBe(EnvironmentKeyChange.Removed);
    expect(await syncEnvironmentKey(database.db, undefined)).toBe(EnvironmentKeyChange.Unchanged);
    expect(await allKeys()).toEqual([]);
  });

  it('takes over a router token with the same value, so one value never names two keys', async () => {
    await importToken(database.db, ENV_KEY, ImportedFrom.Env);
    expect(await syncEnvironmentKey(database.db, ENV_KEY)).toBe(EnvironmentKeyChange.Created);
    expect(await allKeys()).toEqual([expect.objectContaining({ fromEnvironment: true, canManage: true })]);
  });

  it('leaves the other keys alone', async () => {
    await importToken(database.db, OTHER_KEY, ImportedFrom.Env);
    await syncEnvironmentKey(database.db, ENV_KEY);
    await syncEnvironmentKey(database.db, undefined);
    expect(await allKeys()).toEqual([expect.objectContaining({ name: 'MCP_ROUTER_TOKEN', fromEnvironment: false })]);
  });

  it('cannot be revoked from the UI, since the variable would bring it back', async () => {
    await syncEnvironmentKey(database.db, ENV_KEY);
    const { token } = await signInTestOperator(database.db, auth);
    const bearer = { Authorization: `Bearer ${token}` };
    const [listed] = (await gql(KEYS, bearer)).data.apiKeys;
    expect(listed).toMatchObject({ name: 'MCP_ROUTER_API_KEY', canManage: true, fromEnvironment: true });
    const refused = await gql(REVOKE_KEY, bearer, { id: listed.id });
    expect(refused.errors[0].extensions.code).toBe(ErrorCode.Conflict);
    expect(refused.errors[0].message).toContain('Unset the variable');
    expect(await allKeys()).toHaveLength(1);
  });
});
