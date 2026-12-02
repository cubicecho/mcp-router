import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { OidcPairingErrorCode, PairingFailure } from '@cubicecho/better-auth-oidc-pairing';
import { createSetupGate, RATE_LIMIT_DEFAULTS } from '@cubicecho/server-kit/auth';
import { mountAuthRedirects } from '@cubicecho/server-kit/http';
import { ErrorCode, HttpStatus } from '@mcp-router/shared';
import { eq } from 'drizzle-orm';
import express from 'express';
import type { ExecutionResult } from 'graphql';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { type Auth, createAuth } from '../../auth/better-auth.ts';
import { CALLER_OPERATOR, type Identity } from '../../core/context.ts';
import { createTestDb, resetTestDb } from '../../db/__tests__/test-db.ts';
import type { Database } from '../../db/client.ts';
import { accounts } from '../../db/tables/accounts.ts';
import { oidcSettings } from '../../db/tables/oidc-settings.ts';
import { ssoProviders } from '../../db/tables/sso-providers.ts';
import { Role, users } from '../../db/tables/users.ts';
import { createHarness, type Harness } from '../../graphql/__tests__/harness.ts';
import { movePairing, PairingMove } from '../migrate.ts';
import { SsoSource } from '../resolvers.ts';

/** Setup open to anyone, so a new router may be paired without a code. */
const OPEN = createSetupGate({ open: true, startedAt: new Date() });

/** What the test instances sign with. */
const TEST_SECRET = 'test-secret-for-the-router-tests-only-0123456789';

// Pairing with a provider by pasting a setup URL, against a stand-in for
// heautou's Dynamic Client Registration: discovery naming a registration
// endpoint, registration on an initial access token (RFC 7591), and deleting
// the client on its registration access token (RFC 7592).

const PROVIDERS = 'providers { providerId source issuer name redirectUri } canPair';
const SETUP = `query { ssoSetup { ${PROVIDERS} } }`;
const PAIR = `mutation ($url: String!) { pairSso(setupUrl: $url) { ${PROVIDERS} } }`;
const UNPAIR = `mutation ($id: String!) { unpairSso(providerId: $id) { ${PROVIDERS} } }`;
const CONFIG = '{ authConfig { ssoProviders { name signInUrl } } }';
/** The id a provider called heautou is kept under. */
const PROVIDER_ID = 'heautou';
const SIGN_IN_PATH = `/api/auth/oidc-pairing/sign-in/${PROVIDER_ID}`;
const CALLBACK_PATH = `/api/auth/sso/callback/${PROVIDER_ID}`;

const TOKEN = 'iat-good';
const CLIENT_ID = 'mcp-router-client';
const CLIENT_SECRET = 'mcp-router-secret';
const RAT = 'rat-1';

interface FakeDcr {
  issuer: string;
  /** What discovery says the issuer is. Set to something else to forge it. */
  claimedIssuer: string;
  /** Whether discovery names a registration endpoint. */
  canRegister: boolean;
  /** What the next registration answers, when the token is good. */
  answer: 'created' | 'badRedirect' | 'rateLimited';
  /** Bodies and auth headers registration was called with. */
  registrations: { body: Record<string, unknown>; authorization: string | undefined }[];
  /** Auth headers the client was deleted with. */
  deletions: (string | undefined)[];
  /** What deleting answers. */
  deleteStatus: number;
  /** What reading or writing the client's registration answers. */
  manageStatus: number;
  /** Redirect URIs the client was moved to. */
  moves: unknown[];
  close(): Promise<void>;
}

/**
 * Listens on a free loopback port.
 *
 * @param server - The server to start.
 * @returns The origin it answers on.
 */
async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/**
 * Stops a server, dropping its keep-alive connections.
 *
 * @param server - The server to stop.
 * @returns Once it has stopped.
 */
function close(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });
}

/**
 * Starts the stand-in provider, ready to register one client.
 *
 * @returns The provider and what it was asked.
 */
async function startDcr(): Promise<FakeDcr> {
  const app = express();
  const server = createServer(app);
  const issuer = `${await listen(server)}/oidc`;
  const fake: FakeDcr = {
    issuer,
    claimedIssuer: issuer,
    canRegister: true,
    answer: 'created',
    registrations: [],
    deletions: [],
    deleteStatus: HttpStatus.NoContent,
    manageStatus: HttpStatus.Ok,
    moves: [],
    close: () => close(server),
  };
  app.get('/oidc/.well-known/openid-configuration', (_req, res) => {
    res.json({
      issuer: fake.claimedIssuer,
      authorization_endpoint: `${issuer}/auth`,
      token_endpoint: `${issuer}/token`,
      jwks_uri: `${issuer}/jwks`,
      ...(fake.canRegister ? { registration_endpoint: `${issuer}/reg` } : {}),
      token_endpoint_auth_methods_supported: ['client_secret_basic'],
    });
  });
  app.post('/oidc/reg', express.json(), (req, res) => {
    fake.registrations.push({ body: req.body, authorization: req.headers.authorization });
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      res.status(HttpStatus.Unauthorized).json({ error: 'invalid_token', error_description: 'invalid token provided' });
      return;
    }
    if (fake.answer === 'rateLimited') {
      res.status(HttpStatus.TooManyRequests).json({ error: 'too_many_requests' });
      return;
    }
    if (fake.answer === 'badRedirect') {
      res
        .status(HttpStatus.BadRequest)
        .json({ error: 'invalid_redirect_uri', error_description: 'redirect_uris must use https' });
      return;
    }
    res.status(HttpStatus.Created).json({
      ...req.body,
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      registration_access_token: RAT,
      registration_client_uri: `${issuer}/reg/${CLIENT_ID}`,
    });
  });
  const client = (redirectUris: unknown) => ({
    client_id: CLIENT_ID,
    client_secret: CLIENT_SECRET,
    redirect_uris: redirectUris,
    registration_access_token: RAT,
    registration_client_uri: `${issuer}/reg/${CLIENT_ID}`,
    token_endpoint_auth_method: 'client_secret_basic',
  });
  app.get(`/oidc/reg/${CLIENT_ID}`, (_req, res) => {
    res.status(fake.manageStatus).json(client(['http://old.example/api/auth/callback/oidc']));
  });
  app.put(`/oidc/reg/${CLIENT_ID}`, express.json(), (req, res) => {
    fake.moves.push(req.body.redirect_uris);
    res.status(fake.manageStatus).json(client(req.body.redirect_uris));
  });
  app.delete(`/oidc/reg/${CLIENT_ID}`, (req, res) => {
    fake.deletions.push(req.headers.authorization);
    res.status(fake.deleteStatus).end();
  });
  return fake;
}

let database: Database;
let dcr: FakeDcr;
let auth: Auth;
let harness: Harness;
let router: Server;
let appUrl: string;

beforeAll(async () => {
  database = await createTestDb();
});

afterAll(() => database.close());

beforeEach(async () => {
  vi.stubEnv('OIDC_ISSUER', '');
  vi.stubEnv('OIDC_CLIENT_ID', '');
  vi.spyOn(console, 'log').mockImplementation(() => {});
  await resetTestDb(database);
  dcr = await startDcr();
  const app = express();
  router = createServer(app);
  // The router's address: the redirect URI registered with the provider, and the login page, are under it.
  appUrl = await listen(router);
  auth = createAuth(database.db, { baseUrl: appUrl, secret: TEST_SECRET, pinned: null, setupGate: OPEN });
  mountAuthRedirects(app, { auth, serverUrl: appUrl, appUrl });
  harness = await createHarness(database, { auth });
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await harness.close();
  await close(router);
  await dcr.close();
});

/** Who is calling, with the session the plugin reads them from. */
interface Caller extends Identity {
  token?: string;
}

/** Nobody: the login page, signed out. */
const NOBODY: Caller = { caller: null, userId: null, role: null, keyId: null, canManage: false };

/** A GraphQL client bound to one caller, over the real auth, so pairing rebuilds what sign-in uses. */
interface Client {
  run: (query: string, variables?: Record<string, unknown>) => Promise<ExecutionResult>;
  // biome-ignore lint/suspicious/noExplicitAny: each test reads the fields its own query asked for
  expectOk: (query: string, variables?: Record<string, unknown>) => Promise<any>;
}

/**
 * Makes a client for one caller.
 *
 * @param [caller] - Who is calling. Nobody by default.
 * @returns The client.
 */
function client({ token, ...caller }: Caller = NOBODY): Client {
  const headers = new Headers(token === undefined ? {} : { authorization: `Bearer ${token}` });
  const run = (query: string, variables?: Record<string, unknown>) => harness.runAs(caller, query, variables, headers);
  return {
    run,
    expectOk: async (query, variables) => {
      const result = await run(query, variables);
      const [first] = result.errors ?? [];
      if (first !== undefined) {
        throw first.originalError ?? first;
      }
      return result.data;
    },
  };
}

/**
 * Inserts a person, as a session would carry them.
 *
 * @param email - Their address.
 * @param [role] - Their role.
 * @returns Who they are on a session.
 */
async function createUser(email: string, role: Role = Role.User): Promise<Caller> {
  const [user] = await database.db.insert(users).values({ email, name: email, role }).returning();
  if (user === undefined) {
    throw new Error('The user was not inserted.');
  }
  const { internalAdapter } = await auth.$context;
  const { token } = await internalAdapter.createSession(user.id);
  return { caller: CALLER_OPERATOR, userId: user.id, role, keyId: null, canManage: role === Role.Admin, token };
}

/**
 * Whether a user is an admin.
 *
 * @param userId - The user.
 * @returns Their role is admin.
 */
async function isAdmin(userId: string): Promise<boolean> {
  const [user] = await database.db.select({ role: users.role }).from(users).where(eq(users.id, userId));
  return user?.role === Role.Admin;
}

/**
 * Builds the setup URL the stand-in provider would hand out.
 *
 * @param [token] - The initial access token. The good one by default.
 * @param [name] - What the provider calls itself.
 * @returns The URL.
 */
function setupUrl(token = TOKEN, name = 'heautou'): string {
  return `${dcr.issuer}#setup=${encodeURIComponent(token)}&name=${encodeURIComponent(name)}`;
}

/**
 * Pairs, expecting one error.
 *
 * @param url - The setup URL.
 * @param [caller] - Who is calling. Nobody by default.
 * @returns The error's message and extensions.
 */
async function pairError(url: string, caller: Caller = NOBODY) {
  const result = await client(caller).run(PAIR, { url });
  expect(result.errors).toHaveLength(1);
  const [error] = result.errors ?? [];
  return { message: error?.message, ...error?.extensions };
}

/**
 * Creates the router's admin.
 *
 * @param email - Their address.
 * @returns The caller they are on a session.
 */
function makeAdmin(email: string): Promise<Caller> {
  return createUser(email, Role.Admin);
}

/**
 * Reads the kept providers.
 *
 * @returns Their rows.
 */
function keptProviders() {
  return database.db.select().from(ssoProviders);
}

describe('pairSso', () => {
  it('registers the router and puts the button on the login page without a restart', async () => {
    expect((await client().expectOk(CONFIG)).authConfig.ssoProviders).toEqual([]);
    expect((await client().expectOk(SETUP)).ssoSetup).toMatchObject({ providers: [], canPair: true });

    const data = await client().expectOk(PAIR, { url: setupUrl() });
    expect(data.pairSso.providers).toMatchObject([
      { providerId: PROVIDER_ID, source: SsoSource.Paired, name: 'heautou', redirectUri: `${appUrl}${CALLBACK_PATH}` },
    ]);

    expect(dcr.registrations).toHaveLength(1);
    const [registration] = dcr.registrations;
    expect(registration?.authorization).toBe(`Bearer ${TOKEN}`);
    expect(registration?.body).toMatchObject({
      client_name: 'MCP Router',
      redirect_uris: [`${appUrl}${CALLBACK_PATH}`],
    });
    expect((await client().expectOk(CONFIG)).authConfig.ssoProviders).toEqual([
      { name: 'heautou', signInUrl: `${appUrl}${SIGN_IN_PATH}` },
    ]);

    // The running server's sign-in now goes to the provider, as the new client.
    const start = await fetch(`${appUrl}${SIGN_IN_PATH}`, { redirect: 'manual' });
    expect(start.status).toBe(HttpStatus.Found);
    const authorize = new URL(start.headers.get('location') ?? '');
    expect(`${authorize.origin}${authorize.pathname}`).toBe(`${dcr.issuer}/auth`);
    expect(authorize.searchParams.get('client_id')).toBe(CLIENT_ID);
  });

  it('answers no secret', async () => {
    const answers = [
      await client().expectOk(PAIR, { url: setupUrl() }),
      await client().expectOk(SETUP),
      await client().expectOk(CONFIG),
    ];
    for (const secret of [CLIENT_SECRET, RAT, TOKEN]) {
      expect(JSON.stringify(answers)).not.toContain(secret);
    }
  });

  it('refuses past the budget', async () => {
    const { maxAttempts } = RATE_LIMIT_DEFAULTS;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      await pairError('not a url');
    }
    expect(await pairError(setupUrl())).toMatchObject({ code: ErrorCode.TooManyRequests });
    expect(dcr.registrations).toHaveLength(0);
  });

  it('says a used or expired setup URL is spent, and keeps nothing', async () => {
    const error = await pairError(setupUrl('iat-used'));
    expect(error).toMatchObject({ code: ErrorCode.BadUserInput, reason: PairingFailure.Expired });
    expect(error.message).toMatch(/new one/);
    expect(await keptProviders()).toEqual([]);
  });

  it('passes on why the provider refused the registration', async () => {
    dcr.answer = 'badRedirect';
    const error = await pairError(setupUrl());
    expect(error).toMatchObject({ code: ErrorCode.BadUserInput, reason: PairingFailure.Refused });
    expect(error.message).toMatch(/redirect_uris must use https/);
    expect(await keptProviders()).toEqual([]);
  });

  it('says when the provider is rate limiting', async () => {
    dcr.answer = 'rateLimited';
    expect(await pairError(setupUrl())).toMatchObject({
      code: ErrorCode.TooManyRequests,
      reason: PairingFailure.RateLimited,
    });
  });

  it('refuses a discovery document that names another issuer, before sending the token', async () => {
    dcr.claimedIssuer = 'https://evil.example.com/oidc';
    expect(await pairError(setupUrl())).toMatchObject({
      code: ErrorCode.BadUserInput,
      reason: PairingFailure.NotAProvider,
    });
    expect(dcr.registrations).toHaveLength(0);
  });

  it('says when nothing answers at the URL', async () => {
    expect(await pairError('http://127.0.0.1:1/oidc#setup=abc')).toMatchObject({
      reason: PairingFailure.NotAProvider,
    });
  });

  it('says when the provider cannot pair', async () => {
    dcr.canRegister = false;
    expect(await pairError(setupUrl())).toMatchObject({ reason: PairingFailure.NoRegistration });
  });

  it('will not pair the same issuer twice', async () => {
    await client().expectOk(PAIR, { url: setupUrl() });
    expect(await pairError(setupUrl())).toMatchObject({
      code: ErrorCode.Conflict,
      reason: OidcPairingErrorCode.AlreadyPaired,
    });
  });
});

describe('who may pair', () => {
  it('is only whoever has the code on a new router that needs one', async () => {
    const code = 'test-setup-code-0123456789';
    auth = createAuth(database.db, {
      baseUrl: appUrl,
      secret: TEST_SECRET,
      pinned: null,
      setupGate: createSetupGate({ code, open: false, startedAt: new Date() }),
    });
    await harness.close();
    harness = await createHarness(database, { auth });
    const PAIR_WITH =
      'mutation ($url: String!, $code: String) { pairSso(setupUrl: $url, setupCode: $code) { canPair } }';
    const wrong = await client().run(PAIR_WITH, { url: setupUrl(), code: 'guess' });
    expect(wrong.errors?.[0]?.extensions?.code).toBe(ErrorCode.Forbidden);
    expect(dcr.registrations).toHaveLength(0);
    expect((await client().run(PAIR_WITH, { url: setupUrl(), code })).errors).toBeUndefined();
  });

  it('is anyone while there are no accounts', async () => {
    expect((await client().expectOk(SETUP)).ssoSetup.canPair).toBe(true);
  });

  it('is only the admin once anyone has an account', async () => {
    const admin = await makeAdmin('admin@example.com');
    const member = await createUser('member@example.com');

    expect((await client().expectOk(SETUP)).ssoSetup).toMatchObject({ canPair: false });
    expect((await client(member).expectOk(SETUP)).ssoSetup.canPair).toBe(false);
    expect((await client(admin).expectOk(SETUP)).ssoSetup.canPair).toBe(true);

    expect(await pairError(setupUrl())).toMatchObject({ code: ErrorCode.Forbidden });
    expect(await pairError(setupUrl(), member)).toMatchObject({ code: ErrorCode.Forbidden });
    expect(dcr.registrations).toHaveLength(0);

    await client(admin).expectOk(PAIR, { url: setupUrl() });
    expect((await client(admin).expectOk(SETUP)).ssoSetup.providers[0].issuer).toBe(dcr.issuer);
    expect((await client(member).expectOk(SETUP)).ssoSetup.providers[0].issuer).toBeNull();
  });

  it('lists the environment’s provider, which cannot be unpaired', async () => {
    auth = createAuth(database.db, {
      baseUrl: appUrl,
      secret: TEST_SECRET,
      setupGate: OPEN,
      pinned: {
        issuer: 'https://env.example.com/oidc/',
        clientId: 'env-client',
        clientSecret: CLIENT_SECRET,
        clientAuth: 'client_secret_basic',
        name: 'Corp SSO',
      },
    });
    await harness.close();
    harness = await createHarness(database, { auth });
    const admin = await makeAdmin('admin@example.com');

    expect((await client(admin).expectOk(SETUP)).ssoSetup.providers).toMatchObject([
      { providerId: 'oidc', source: SsoSource.Env, name: 'Corp SSO', issuer: 'https://env.example.com/oidc/' },
    ]);
    const result = await client(admin).run(UNPAIR, { id: 'oidc' });
    expect(result.errors?.[0]?.extensions).toMatchObject({
      code: ErrorCode.Forbidden,
      reason: OidcPairingErrorCode.SetByEnvironment,
    });
  });

  const TEST_SOURCE = { method: 'test' };

  it('makes the first account better-auth creates the admin, and no other', async () => {
    const internal = (await auth.$context).internalAdapter;
    const first = await internal.createUser(
      { email: 'first@example.com', name: 'first', emailVerified: true },
      TEST_SOURCE,
    );
    const second = await internal.createUser(
      { email: 'second@example.com', name: 'second', emailVerified: true },
      TEST_SOURCE,
    );
    expect(await isAdmin(first.id)).toBe(true);
    expect(await isAdmin(second.id)).toBe(false);
  });
});

describe('unpairSso', () => {
  it('deletes the client at the provider and takes the button away', async () => {
    const admin = await makeAdmin('admin@example.com');
    await client(admin).expectOk(PAIR, { url: setupUrl() });

    const data = await client(admin).expectOk(UNPAIR, { id: PROVIDER_ID });
    expect(data.unpairSso.providers).toEqual([]);
    expect(dcr.deletions).toEqual([`Bearer ${RAT}`]);
    expect(await keptProviders()).toEqual([]);
    expect((await client(admin).expectOk(CONFIG)).authConfig.ssoProviders).toEqual([]);

    // With nothing paired, the sign-in route sends the browser back to the login page.
    const start = await fetch(`${appUrl}${SIGN_IN_PATH}`, { redirect: 'manual' });
    const location = new URL(start.headers.get('location') ?? '');
    expect(location.pathname).toBe('/login');
    expect(location.searchParams.get('error')).toBeTruthy();
  });

  it('answers NOT_FOUND for an id no provider has', async () => {
    const admin = await makeAdmin('admin@example.com');
    const result = await client(admin).run(UNPAIR, { id: 'nobody' });
    expect(result.errors?.[0]?.extensions?.code).toBe(ErrorCode.NotFound);
  });

  it('counts a client the provider already removed as gone', async () => {
    const admin = await makeAdmin('admin@example.com');
    await client(admin).expectOk(PAIR, { url: setupUrl() });
    dcr.deleteStatus = HttpStatus.Unauthorized;
    await client(admin).expectOk(UNPAIR, { id: PROVIDER_ID });
    expect(await keptProviders()).toEqual([]);
  });

  it('forgets the pairing even when the provider will not delete the client', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const admin = await makeAdmin('admin@example.com');
    await client(admin).expectOk(PAIR, { url: setupUrl() });
    dcr.deleteStatus = HttpStatus.InternalServerError;
    await client(admin).expectOk(UNPAIR, { id: PROVIDER_ID });
    expect(await keptProviders()).toEqual([]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('[auth]'));
  });

  it('is the admin’s once anyone has an account', async () => {
    await client().expectOk(PAIR, { url: setupUrl() });
    const member = await createUser('member@example.com');
    const result = await client(member).run(UNPAIR, { id: PROVIDER_ID });
    expect(result.errors?.[0]?.extensions?.code).toBe(ErrorCode.Forbidden);
    expect(await keptProviders()).toHaveLength(1);
  });
});

describe('moving a pairing from before 4.0', () => {
  /** Keeps a pairing as 3.x did, with one person who signed in through it. */
  const keepOldPairing = async (over: Partial<typeof oidcSettings.$inferInsert> = {}) => {
    await database.db.insert(oidcSettings).values({
      issuer: dcr.issuer,
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      name: 'heautou',
      registrationAccessToken: RAT,
      registrationClientUri: `${dcr.issuer}/reg/${CLIENT_ID}`,
      ...over,
    });
    const { userId } = await createUser('ada@example.com');
    await database.db.insert(accounts).values({ userId: userId ?? '', providerId: 'oidc', accountId: 'u1' });
  };
  const move = (hasEnvProvider = false) => movePairing(database.db, { baseUrl: appUrl, hasEnvProvider });
  const accountProviders = async () => (await database.db.select().from(accounts)).map((row) => row.providerId);
  const oldRows = () => database.db.select().from(oidcSettings);

  it('does nothing without one', async () => {
    expect(await move()).toEqual({ move: PairingMove.None });
  });

  it('moves the client to its new redirect URI, and its people to its new id', async () => {
    await keepOldPairing();
    expect(await move()).toEqual({ move: PairingMove.Moved });
    expect(dcr.moves).toEqual([[`${appUrl}${CALLBACK_PATH}`]]);
    expect(await keptProviders()).toMatchObject([{ providerId: PROVIDER_ID, issuer: dcr.issuer, name: 'heautou' }]);
    expect(await accountProviders()).toEqual([PROVIDER_ID]);
    expect(await oldRows()).toEqual([]);
    // And sign-in works with it.
    const start = await fetch(`${appUrl}${SIGN_IN_PATH}`, { redirect: 'manual' });
    const authorize = new URL(start.headers.get('location') ?? '');
    expect(authorize.searchParams.get('redirect_uri')).toBe(`${appUrl}${CALLBACK_PATH}`);
    expect(await move()).toEqual({ move: PairingMove.None });
  });

  it('leaves the accounts under oidc alone when that is the environment’s provider', async () => {
    await keepOldPairing();
    await move(true);
    expect(await accountProviders()).toEqual(['oidc']);
  });

  it('keeps the old row for the next start when the provider cannot be reached', async () => {
    await keepOldPairing({ issuer: 'http://127.0.0.1:1/oidc' });
    expect((await move()).move).toBe(PairingMove.Deferred);
    expect(await oldRows()).toHaveLength(1);
    expect(await accountProviders()).toEqual(['oidc']);
  });

  it('drops a pairing the provider will not move, and says why', async () => {
    await keepOldPairing({ registrationClientUri: null, registrationAccessToken: null });
    expect(await move()).toMatchObject({ move: PairingMove.Dropped, reason: expect.any(String) });
    expect(await oldRows()).toEqual([]);
    expect(await keptProviders()).toEqual([]);
  });
});
