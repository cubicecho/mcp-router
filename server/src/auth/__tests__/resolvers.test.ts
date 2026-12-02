import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRateLimiter, createSetupGate } from '@cubicecho/server-kit/auth';
import { ErrorCode, HttpStatus } from '@mcp-router/shared';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb, createTestStore, resetTestDb } from '../../db/__tests__/test-db.ts';
import type { Database } from '../../db/client.ts';
import { users } from '../../db/tables/users.ts';
import { GatewayManager } from '../../gateway/manager.ts';
import { type BuiltApp, createApp } from '../../http/app.ts';
import { LOCAL_ADMIN_EMAIL, retireLocalAdmin } from '../admin.ts';
import type { Auth } from '../better-auth.ts';
import { createAuth, KEY_PREFIX } from '../better-auth.ts';
import { createTestAuth, mintTestKey, signInTestOperator } from './test-auth.ts';

// Signing in to the UI and the API keys machine callers use, over the real HTTP doors.

const AUTH_CONFIG = '{ authConfig { setup { needsCode codeIsInLog endsAt } ssoProviders { name signInUrl } } }';
const SET_UP = 'mutation ($email: String!, $code: String) { setUp(email: $email, code: $code) { token userId } }';
const MAKE_LINK = 'mutation { createSignInLink { token expiresAt } }';
const SPEND_LINK = 'mutation ($token: String!) { spendSignInLink(token: $token) { token userId } }';
/** The operator's setup code in the tests that need one. */
const CODE = 'test-setup-code-0123456789';
const ME = '{ me { email role } }';
const CREATE_KEY = 'mutation ($name: String!) { createApiKey(name: $name) { key apiKey { id name start expiresAt } } }';
const KEYS = '{ apiKeys { id name start createdAt lastUsedAt expiresAt } }';
const REVOKE_KEY = 'mutation ($id: UUID!) { revokeApiKey(id: $id) }';
const STATUS = '{ routerStatus { serverCount } }';

describe('signing in and API keys', () => {
  let database: Database;
  let dataDir: string;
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
    dataDir = await mkdtemp(path.join(tmpdir(), 'mcp-router-auth-'));
    await resetTestDb(database);
    const store = await createTestStore(database, dataDir);
    manager = new GatewayManager(() => store.getSettings());
    auth = createTestAuth(database.db);
    ({ app } = createApp({
      db: database.db,
      auth,
      store,
      manager,
      limiter: createRateLimiter({ maxAttempts: 2 }),
      appDistDir: path.join(dataDir, 'no-such-dist'),
    }));
  });

  afterEach(async () => {
    await manager.stopAll();
    await rm(dataDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  /**
   * Posts one operation to /graphql.
   *
   * @param query - The operation.
   * @param [credential] - Headers to send it with.
   * @param [variables] - Its variables.
   * @returns The answer's body.
   */
  const gql = async (query: string, credential: Record<string, string> = {}, variables?: Record<string, unknown>) =>
    (await request(app).post('/graphql').set(credential).send({ query, variables })).body;
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  /** Rebuilds the app over a router whose setup needs `CODE`. */
  const needingCode = async (code = CODE) => {
    const store = await createTestStore(database, dataDir);
    auth = createAuth(database.db, {
      baseUrl: 'http://localhost:3000',
      setupGate: createSetupGate({ code, open: false, startedAt: new Date() }),
    });
    ({ app } = createApp({
      db: database.db,
      auth,
      store,
      manager,
      limiter: createRateLimiter({ maxAttempts: 2 }),
    }));
  };

  it('tells a new router’s sign-in page how it is set up, and nothing once it is', async () => {
    await needingCode();
    expect((await gql(AUTH_CONFIG)).data.authConfig).toEqual({
      setup: { needsCode: true, codeIsInLog: false, endsAt: null },
      ssoProviders: [],
    });
    await gql(SET_UP, {}, { email: 'ada@example.com', code: CODE });
    expect((await gql(AUTH_CONFIG)).data.authConfig.setup).toBeNull();
  });

  it('says when the code is one the server made up, and never the code', async () => {
    await needingCode('');
    const answer = await gql(AUTH_CONFIG);
    expect(answer.data.authConfig.setup).toMatchObject({ needsCode: true, codeIsInLog: true });
    const { generatedCode } = auth.setupGate;
    expect(JSON.stringify(answer)).not.toContain(generatedCode);
  });

  it('sets a new router up with the code, once, as its admin', async () => {
    await needingCode();
    const wrong = await gql(SET_UP, {}, { email: 'ada@example.com', code: 'not-the-code' });
    expect(wrong.errors[0].extensions).toMatchObject({ code: ErrorCode.Forbidden, reason: 'WRONG_SETUP_CODE' });
    const { data } = await gql(SET_UP, {}, { email: ' Ada@Example.com ', code: CODE });
    const me = await gql(ME, bearer(data.setUp.token));
    expect(me.data.me).toEqual({ email: 'ada@example.com', role: 'admin' });
    await needingCode();
    const again = await gql(SET_UP, {}, { email: 'eve@example.com', code: CODE });
    expect(again.errors[0].extensions).toMatchObject({ code: ErrorCode.Conflict, reason: 'ALREADY_SET_UP' });
  });

  it('throttles guessing the code', async () => {
    await needingCode();
    for (const guess of ['a', 'b']) {
      await gql(SET_UP, {}, { email: 'eve@example.com', code: guess });
    }
    const third = await gql(SET_UP, {}, { email: 'eve@example.com', code: CODE });
    expect(third.errors[0].extensions.code).toBe(ErrorCode.TooManyRequests);
  });

  it('signs another device in once with a link a session made', async () => {
    const { token } = await signInTestOperator(database.db, auth);
    const key = await mintTestKey(database.db, auth);
    expect((await gql(MAKE_LINK, bearer(key))).errors[0].extensions.code).toBe(ErrorCode.Forbidden);
    const { data } = await gql(MAKE_LINK, bearer(token));
    const spent = await gql(SPEND_LINK, {}, { token: data.createSignInLink.token });
    expect((await gql(ME, bearer(spent.data.spendSignInLink.token))).data.me.role).toBe('admin');
    const again = await gql(SPEND_LINK, {}, { token: data.createSignInLink.token });
    expect(again.errors[0].extensions.code).toBe(ErrorCode.BadUserInput);
  });

  it('throttles spending a one-time token, whose refusal is never UNAUTHENTICATED', async () => {
    const spend = () => gql('mutation { verifyOidcSignIn(token: "guess") { token } }');
    expect((await spend()).errors[0].extensions.code).toBe(ErrorCode.BadUserInput);
    await spend();
    const third = await spend();
    expect(third.errors[0].extensions.code).toBe(ErrorCode.TooManyRequests);
    expect(third.errors[0].extensions.retryAfter).toBeGreaterThan(0);
  });

  it('throttles spending a sign-in link', async () => {
    const spend = () => gql(SPEND_LINK, {}, { token: 'guess' });
    expect((await spend()).errors[0].extensions.code).toBe(ErrorCode.BadUserInput);
    await spend();
    const third = await spend();
    expect(third.errors[0].extensions.code).toBe(ErrorCode.TooManyRequests);
  });

  /** Makes the account SECURE_LOCAL_NET signed everyone in as, and a session on it. */
  const keepLocalAdmin = async () => {
    const [local] = await database.db
      .insert(users)
      .values({ email: LOCAL_ADMIN_EMAIL, name: 'Local admin', role: 'admin' })
      .returning({ id: users.id });
    const { internalAdapter } = await auth.$context;
    const { token } = await internalAdapter.createSession(local?.id ?? '');
    return token;
  };

  /** Signs a person in, as a provider would have. */
  const signInPerson = async (email: string) => {
    const { internalAdapter } = await auth.$context;
    const user = await internalAdapter.createUser({ email, name: 'Ada', emailVerified: true }, { method: 'test' });
    await internalAdapter.createAccount({ userId: user.id, providerId: 'oidc', accountId: email });
    const { token } = await internalAdapter.createSession(user.id);
    return { id: user.id, token };
  };
  const roleOf = async (token: string) => (await gql(ME, bearer(token))).data.me.role;

  it('makes the local admin the owner when it is the only account, and signs it out', async () => {
    const local = await keepLocalAdmin();
    expect(await retireLocalAdmin(database.db)).toBe('owner');
    expect((await gql(ME, bearer(local))).errors[0].extensions.code).toBe(ErrorCode.Unauthenticated);
    const [owner] = await database.db.select().from(users);
    expect(owner).toMatchObject({ email: 'owner@mcp-router.invalid', role: 'admin' });
    expect(await retireLocalAdmin(database.db)).toBeNull();
  });

  it('makes the local admin a user beside people, and the first who signed in the admin', async () => {
    const local = await keepLocalAdmin();
    const first = await signInPerson('ada@example.com');
    const second = await signInPerson('bob@example.com');
    await database.db.update(users).set({ role: 'user' }).where(eq(users.id, first.id));
    expect(await retireLocalAdmin(database.db)).toBe('user');
    expect([await roleOf(first.token), await roleOf(second.token)]).toEqual(['admin', 'user']);
    expect((await gql(ME, bearer(local))).errors[0].extensions.code).toBe(ErrorCode.Unauthenticated);
  });

  it('changes nothing on a router that never had one', async () => {
    const first = await signInPerson('ada@example.com');
    expect(await retireLocalAdmin(database.db)).toBeNull();
    expect(await roleOf(first.token)).toBe('admin');
  });

  it('lets a person fix an address nothing has verified', async () => {
    const { token } = await signInTestOperator(database.db, auth);
    const changed = await gql('mutation { changeEmail(newEmail: " New@Example.com ") { status } }', bearer(token));
    expect(changed.errors).toBeUndefined();
    expect((await gql(ME, bearer(token))).data.me.email).toBe('new@example.com');
  });

  it('refuses everything but signing in to nobody', async () => {
    expect((await gql(STATUS)).errors[0].extensions.code).toBe(ErrorCode.Unauthenticated);
    expect((await gql(KEYS)).errors[0].extensions.code).toBe(ErrorCode.Unauthenticated);
  });

  it('makes a key from a session, shows it once, and lists it without it', async () => {
    const { token } = await signInTestOperator(database.db, auth);
    const { data } = await gql(CREATE_KEY, bearer(token), { name: 'claude' });
    const { key, apiKey } = data.createApiKey;
    expect(key.startsWith(KEY_PREFIX)).toBe(true);
    expect(apiKey).toMatchObject({ name: 'claude', expiresAt: null });
    expect(key.startsWith(apiKey.start)).toBe(true);
    const listed = await gql(KEYS, bearer(token));
    expect(listed.data.apiKeys).toEqual([expect.objectContaining({ id: apiKey.id, name: 'claude' })]);
    expect(JSON.stringify(listed)).not.toContain(key);
  });

  it('takes the key on /graphql as an agent and on /mcp, in either header', async () => {
    const key = await mintTestKey(database.db, auth);
    expect((await gql(STATUS, bearer(key))).data.routerStatus).toEqual({ serverCount: 0 });
    expect((await gql(STATUS, { 'x-api-key': key })).data.routerStatus).toEqual({ serverCount: 0 });
    expect((await request(app).post('/mcp').set(bearer(key)).send({})).status).not.toBe(HttpStatus.Unauthorized);
    expect((await request(app).post('/mcp').set('x-api-key', key).send({})).status).not.toBe(HttpStatus.Unauthorized);
    // The key records its use.
    const { token } = await signInTestOperator(database.db, auth);
    const [listed] = (await gql(KEYS, bearer(token))).data.apiKeys;
    expect(listed.lastUsedAt).toEqual(expect.any(String));
  });

  it('refuses a key what only a person may do: keys, sessions, settings, the signed-in person', async () => {
    const key = await mintTestKey(database.db, auth);
    for (const query of [KEYS, ME, '{ listSessions { id } }']) {
      expect((await gql(query, bearer(key))).errors[0].extensions.code).toBe(ErrorCode.Forbidden);
    }
    const minted = await gql(CREATE_KEY, bearer(key), { name: 'successor' });
    expect(minted.errors[0].extensions.code).toBe(ErrorCode.Forbidden);
    const settings = await gql(
      'mutation { updateSetting(set: { lanAdvertise: true }, where: { id: { eq: 1 } }) { lanAdvertise } }',
      bearer(key),
    );
    expect(settings.errors[0].extensions.code).toBe(ErrorCode.Forbidden);
  });

  it('refuses /mcp to a session: MCP clients carry keys', async () => {
    const { token } = await signInTestOperator(database.db, auth);
    expect((await request(app).post('/mcp').set(bearer(token)).send({})).status).toBe(HttpStatus.Unauthorized);
  });

  it('revokes a key, which stops working on its next request', async () => {
    const key = await mintTestKey(database.db, auth);
    const { token } = await signInTestOperator(database.db, auth);
    const [listed] = (await gql(KEYS, bearer(token))).data.apiKeys;
    expect((await gql(REVOKE_KEY, bearer(token), { id: listed.id })).data.revokeApiKey).toBe(true);
    expect((await request(app).post('/mcp').set(bearer(key)).send({})).status).toBe(HttpStatus.Unauthorized);
    expect((await gql(STATUS, bearer(key))).errors[0].extensions.code).toBe(ErrorCode.Unauthenticated);
    const again = await gql(REVOKE_KEY, bearer(token), { id: listed.id });
    expect(again.errors[0].extensions.code).toBe(ErrorCode.NotFound);
  });

  it('refuses a request that sends two different keys', async () => {
    const key = await mintTestKey(database.db, auth);
    const both = await gql(STATUS, { ...bearer(key), 'x-api-key': `${KEY_PREFIX}other` });
    expect(both.errors[0].extensions.code).toBe(ErrorCode.BadUserInput);
  });

  it('signs out, which ends the session', async () => {
    const { token } = await signInTestOperator(database.db, auth);
    expect((await gql('mutation { signOut { success } }', bearer(token))).data.signOut.success).toBe(true);
    expect((await gql(ME, bearer(token))).errors[0].extensions.code).toBe(ErrorCode.Unauthenticated);
  });
});
