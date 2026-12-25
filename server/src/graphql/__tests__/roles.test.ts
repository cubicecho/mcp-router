import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ErrorCode } from '@mcp-router/shared';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestAuth, TEST_ROUTER_URL } from '../../auth/__tests__/test-auth.ts';
import type { Auth } from '../../auth/better-auth.ts';
import { IMPORTED_KEY_OWNER, ImportedFrom, importToken } from '../../auth/keys.ts';
import type { ConfigStore } from '../../config/store.ts';
import { createTestDb, createTestStore, resetTestDb } from '../../db/__tests__/test-db.ts';
import type { Database } from '../../db/client.ts';
import { accounts } from '../../db/tables/accounts.ts';
import { apikeys } from '../../db/tables/apikeys.ts';
import { sessions } from '../../db/tables/sessions.ts';
import { GatewayManager } from '../../gateway/manager.ts';
import { reconcileOnChange } from '../../gateway/reconcile.ts';
import { createApp } from '../../http/app.ts';

// Who may do what, through the real app: credentials in, refusals out.

const SECRET = 'sk-very-secret';
const INSTALL = `mutation { installServer(input: { name: "mine", source: { type: "remote" },
  transport: { type: "streamable-http", url: "http://127.0.0.1:9/mcp" } }) { name } }`;

/** Stands for the id of the server `box`, which each test saves anew. */
const BOX_ID = '$BOX_ID';

/** What takes `canManage`: each runs commands on the host, changes what runs, or ends someone else's work. */
const MANAGED = [
  INSTALL,
  `mutation { updateServer(id: "${BOX_ID}", input: { enabled: false }) { name } }`,
  `mutation { deleteServer(id: "${BOX_ID}") { name } }`,
  `mutation { restartServer(id: "${BOX_ID}") { __typename } }`,
  `mutation { clearServerActivity(id: "${BOX_ID}") }`,
  'mutation { reloadConfig { reloaded } }',
  'mutation { createWorkspace(values: { slug: "w", name: "W" }) { id } }',
  'mutation { saveWorkspace(input: { name: "w", members: [{ serverId: "00000000-0000-4000-8000-000000000001", args: ["-c", "id"] }] }) { slug } }',
  '{ serversAggregate { count } }',
  '{ workspaceMembersGroupBy(groupBy: [url]) { count } }',
];

/** Reads that would give a credential away one guess at a time. */
const PROBES = [
  `{ servers(where: { env: { eq: { TOKEN: "${SECRET}" } } }) { name } }`,
  '{ workspaceMembers(orderBy: { url: { direction: asc, priority: 1 } }) { cursor } }',
  '{ workspaceMembers(distinct: [url]) { id } }',
  '{ workspaces(where: { members: { some: { url: { like: "%a%" } } } }) { slug } }',
  '{ workspaces { members(where: { url: { like: "%a%" } }) { id } } }',
];

describe('roles', () => {
  let database: Database;
  let dataDir: string;
  let store: ConfigStore;
  let manager: GatewayManager;
  let auth: Auth;
  let app: Express;
  let unfollow: () => void;
  let admin: string;
  let user: string;

  beforeAll(async () => {
    database = await createTestDb();
  });
  afterAll(() => database.close());

  /** Signs a person in, as a provider would have. The first is the admin. */
  const signIn = async (email: string) => {
    const { internalAdapter } = await auth.$context;
    const made = await internalAdapter.createUser({ email, name: email, emailVerified: true }, { method: 'test' });
    const { token } = await internalAdapter.createSession(made.id);
    return token;
  };
  const gql = async (query: string, credential?: string) => {
    const req = request(app).post('/graphql');
    if (credential !== undefined) {
      req.set('authorization', `Bearer ${credential}`);
    }
    return (await req.send({ query })).body;
  };
  const codeOf = async (query: string, credential?: string) => {
    const { errors } = await gql(query, credential);
    return errors?.[0]?.extensions?.code;
  };
  const makeKey = async (session: string, canManage: boolean): Promise<string> => {
    const { data } = await gql(`mutation { createApiKey(name: "k", canManage: ${canManage}) { key } }`, session);
    return data.createApiKey.key;
  };
  const idOf = async (session: string): Promise<string> => (await gql('{ me { id } }', session)).data.me.id;

  beforeEach(async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await resetTestDb(database);
    dataDir = await mkdtemp(path.join(tmpdir(), 'mcp-router-roles-'));
    store = await createTestStore(database, dataDir);
    manager = new GatewayManager(() => store.getSettings());
    unfollow = reconcileOnChange({ store, manager });
    auth = createTestAuth(database.db, TEST_ROUTER_URL);
    ({ app } = createApp({
      db: database.db,
      auth,
      store,
      manager,
      appDistDir: path.join(dataDir, 'no-such-dist'),
    }));
    admin = await signIn('admin@example.com');
    user = await signIn('user@example.com');
    await store.saveServer({
      name: 'box',
      enabled: false,
      source: { type: 'npm', package: 'box', version: '1.0.0' },
      transport: { type: 'stdio', command: 'node', args: ['--token', SECRET] },
      env: { TOKEN: SECRET },
      envMeta: {},
      isolation: 'shared',
      forwardCaller: true,
      forwardHeaders: [],
    });
    const { data: boxes } = await gql('{ servers { id } }', admin);
    const saved = await gql(
      `mutation { saveWorkspace(input: { name: "team", members: [{ serverId: "${boxes.servers[0].id}", env: { TOKEN: "${SECRET}" } }] }) { slug } }`,
      admin,
    );
    expect(saved.errors).toBeUndefined();
  });

  afterEach(async () => {
    unfollow();
    await manager.stopAll();
    await rm(dataDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  /**
   * Fills in the id of the server `box`.
   *
   * @param query - One of {@link MANAGED}.
   * @returns The query to send.
   */
  const withBox = (query: string) => query.replaceAll(BOX_ID, store.getServerByName('box')?.id ?? '');

  it.each(MANAGED)('refuses a user and a plain key, even an admin’s: %s', async (managed) => {
    const query = withBox(managed);
    expect(await codeOf(query, user)).toBe(ErrorCode.Forbidden);
    expect(await codeOf(query, await makeKey(admin, false))).toBe(ErrorCode.Forbidden);
    expect(await codeOf(query)).toBe(ErrorCode.Unauthenticated);
  });

  it.each(MANAGED)('lets an admin, and a key an admin gave the scope: %s', async (managed) => {
    const query = withBox(managed);
    // A server that can't be reached may still fail its own way, but never as refused or as no such operation.
    const refusals = [ErrorCode.Forbidden, ErrorCode.Unauthenticated, 'GRAPHQL_VALIDATION_FAILED'];
    const scoped = await makeKey(admin, true);
    expect(refusals).not.toContain(await codeOf(query, admin));
    expect(refusals).not.toContain(await codeOf(query, scoped));
  });

  it('lets a user and a plain key read what there is, without its credentials', async () => {
    const query =
      '{ servers { name transport env } workspaces(limit: 5) { slug members(limit: 5) { env args headers url } } }';
    for (const credential of [user, await makeKey(admin, false)]) {
      const { data, errors } = await gql(query, credential);
      expect(errors).toBeUndefined();
      expect(data.servers).toEqual([{ name: 'box', transport: { type: 'stdio', command: '', args: [] }, env: {} }]);
      expect(data.workspaces[0].members).toEqual([{ env: null, args: null, headers: null, url: null }]);
      expect(JSON.stringify(data)).not.toContain(SECRET);
    }
    expect(JSON.stringify(await gql(query, admin))).toContain(SECRET);
  });

  it.each(PROBES)('refuses a user guessing at credentials: %s', async (query) => {
    expect(await codeOf(query, user)).toBe(ErrorCode.Forbidden);
    expect((await gql(query, admin)).errors).toBeUndefined();
  });

  it('keeps settings, people and providers for admins, and from every key', async () => {
    const scoped = await makeKey(admin, true);
    const userId = await idOf(user);
    for (const query of [
      'mutation { updateSetting(set: { maxSessions: 9 }, where: { id: { eq: 1 } }) { id } }',
      '{ people { id } }',
      `mutation { setUserRole(userId: "${userId}", role: admin) { id } }`,
      `mutation { deleteUser(userId: "${userId}") }`,
    ]) {
      expect(await codeOf(query, user)).toBe(ErrorCode.Forbidden);
      expect(await codeOf(query, scoped)).toBe(ErrorCode.Forbidden);
    }
    expect((await gql('{ people { email role } }', admin)).data.people).toEqual([
      { email: 'admin@example.com', role: 'admin' },
      { email: 'user@example.com', role: 'user' },
    ]);
  });

  it('lets no user make a key that manages servers', async () => {
    expect(await codeOf('mutation { createApiKey(name: "k", canManage: true) { key } }', user)).toBe(
      ErrorCode.Forbidden,
    );
  });

  it('shows and revokes a person’s own keys, and everyone’s for an admin', async () => {
    await makeKey(admin, false);
    await makeKey(user, false);
    const keysOf = async (session: string) =>
      (await gql('{ apiKeys { id ownerEmail canManage } }', session)).data.apiKeys;
    const own = await keysOf(user);
    expect(own).toMatchObject([{ ownerEmail: 'user@example.com', canManage: false }]);
    const all = await keysOf(admin);
    expect(all).toHaveLength(2);
    const adminKey = all.find((key: { ownerEmail: string }) => key.ownerEmail === 'admin@example.com');
    expect(await codeOf(`mutation { revokeApiKey(id: "${adminKey.id}") }`, user)).toBe(ErrorCode.NotFound);
    expect((await gql(`mutation { revokeApiKey(id: "${own[0].id}") }`, admin)).data.revokeApiKey).toBe(true);
  });

  it('applies a demotion on the next request, to the person’s keys too', async () => {
    const scoped = await makeKey(admin, true);
    const [adminId, userId] = [await idOf(admin), await idOf(user)];
    await gql(`mutation { setUserRole(userId: "${userId}", role: admin) { id } }`, admin);
    expect(await codeOf('mutation { reloadConfig { reloaded } }', user)).toBeUndefined();
    await gql(`mutation { setUserRole(userId: "${adminId}", role: user) { id } }`, user);
    expect(await codeOf('mutation { reloadConfig { reloaded } }', admin)).toBe(ErrorCode.Forbidden);
    expect(await codeOf('mutation { reloadConfig { reloaded } }', scoped)).toBe(ErrorCode.Forbidden);
  });

  it('keeps one admin', async () => {
    const adminId = await idOf(admin);
    expect(await codeOf(`mutation { setUserRole(userId: "${adminId}", role: user) { id } }`, admin)).toBe(
      ErrorCode.Conflict,
    );
  });

  describe('deleting an account', () => {
    const deletes = (id: string) => `mutation { deleteUser(userId: "${id}") }`;
    const NOBODY = '00000000-0000-4000-8000-00000000dead';

    it('takes the person’s sessions, provider links, sign-in links and keys with it, and nobody else’s', async () => {
      const [adminId, userId] = [await idOf(admin), await idOf(user)];
      const { internalAdapter } = await auth.$context;
      await internalAdapter.linkAccount({ userId, providerId: 'oidc', accountId: 'subject-1' });
      await importToken(database.db, 'an-old-router-token-0123456789', ImportedFrom.Env);
      const [theirKey, adminKey] = [await makeKey(user, false), await makeKey(admin, false)];
      const link = (await gql('mutation { createSignInLink { token } }', user)).data.createSignInLink.token;
      expect(await codeOf('{ servers { id } }', theirKey)).toBeUndefined();

      expect((await gql(deletes(userId), admin)).data.deleteUser).toBe(true);

      expect(await codeOf('{ me { id } }', user)).toBe(ErrorCode.Unauthenticated);
      expect(await codeOf('{ servers { id } }', theirKey)).toBe(ErrorCode.Unauthenticated);
      expect(await codeOf(`mutation { spendSignInLink(token: "${link}") { token } }`)).toBe(ErrorCode.BadUserInput);
      expect(await codeOf('{ servers { id } }', adminKey)).toBeUndefined();
      expect((await gql('{ people { id } }', admin)).data.people).toEqual([{ id: adminId }]);
      expect(await database.db.select().from(accounts)).toEqual([]);
      const sessionOwners = await database.db.select({ userId: sessions.userId }).from(sessions);
      expect(sessionOwners).toEqual([{ userId: adminId }]);
      const keyOwners = await database.db.select({ owner: apikeys.referenceId }).from(apikeys);
      expect(keyOwners.map(({ owner }) => owner).sort()).toEqual([adminId, IMPORTED_KEY_OWNER].sort());
    });

    it('takes the person’s keys when their id is written in uppercase', async () => {
      const theirKey = await makeKey(user, false);
      const uppercaseId = (await idOf(user)).toUpperCase();

      expect((await gql(deletes(uppercaseId), admin)).data.deleteUser).toBe(true);

      expect(await codeOf('{ servers { id } }', theirKey)).toBe(ErrorCode.Unauthenticated);
    });

    it('refuses the last admin and changes nothing', async () => {
      const scoped = await makeKey(admin, true);
      expect(await codeOf(deletes(await idOf(admin)), admin)).toBe(ErrorCode.Conflict);
      expect(await codeOf('mutation { reloadConfig { reloaded } }', admin)).toBeUndefined();
      expect(await codeOf('mutation { reloadConfig { reloaded } }', scoped)).toBeUndefined();
    });

    it('lets an admin delete their own account while there is another', async () => {
      const [adminId, userId] = [await idOf(admin), await idOf(user)];
      await gql(`mutation { setUserRole(userId: "${userId}", role: admin) { id } }`, admin);
      expect((await gql(deletes(adminId), admin)).data.deleteUser).toBe(true);
      expect(await codeOf('{ me { id } }', admin)).toBe(ErrorCode.Unauthenticated);
      expect(await codeOf(deletes(userId), user)).toBe(ErrorCode.Conflict);
    });

    it('answers NOT_FOUND for an id with no account', async () => {
      expect(await codeOf(deletes(NOBODY), admin)).toBe(ErrorCode.NotFound);
    });

    it('refuses a caller who is signed out', async () => {
      expect(await codeOf(deletes(await idOf(user)))).toBe(ErrorCode.Unauthenticated);
    });
  });
});
