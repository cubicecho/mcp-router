import './config/preflight.ts';

import { createAdvertiser } from '@cubicecho/mcp-discovery/mdns';
import { createSetupGate, isSetUp, setupNotice, setupProblem } from '@cubicecho/server-kit/auth';
import { DatabaseBootError, prepareDatabase } from '@cubicecho/server-kit/db';
import { oidcRedirectUri, stopOnSignals } from '@cubicecho/server-kit/http';
import type { ReleaseLock } from '@cubicecho/server-kit/lock';
import { ROUTER_TITLE, TRANSPORT_STREAMABLE_HTTP } from '@mcp-router/shared';
import { retireLocalAdmin } from './auth/admin.ts';
import { type Auth, createAuth } from './auth/better-auth.ts';
import { ENVIRONMENT_KEY_NOTICES, ImportedFrom, syncEnvironmentKey } from './auth/keys.ts';
import { carryOverRouterTokens } from './auth/router-token.ts';
import {
  databaseUrl,
  dbConnectTimeoutMs,
  envApiKey,
  dataDir as envDataDir,
  isLoopbackHost,
  isProduction,
  listenHost,
  listenPort,
  OIDC_PROVIDER_ID,
  type OidcConfig,
  oidcConfig,
  openSetup,
  retiredVariableWarnings,
  routerUrl,
  setupCode,
} from './config/env.ts';
import { fatal } from './config/preflight.ts';
import { ConfigStore } from './config/store.ts';
import { type Database, type DB, openDatabase } from './db/client.ts';
import { holdDatabaseLock } from './db/lock.ts';
import { createLanServers } from './discovery/lan-servers.ts';
import { GatewayManager } from './gateway/manager.ts';
import { reconcileOnChange } from './gateway/reconcile.ts';
import { createApp } from './http/app.ts';
import { tuneInbound } from './http/tuning.ts';
import { OAuthService } from './oauth/service.ts';
import { movePairing, PairingMove } from './sso/migrate.ts';

/**
 * Opens and migrates the database, loads the config, starts the gateway and the HTTP server, and arranges a graceful
 * stop on SIGTERM or SIGINT.
 */
async function main(): Promise<void> {
  // Before anything waits: an open setup closes a fixed time from now.
  const startedAt = new Date();
  // Preflight has refused a missing or malformed one.
  const url = databaseUrl();
  const dataDir = envDataDir();
  const database = openDatabase(url, { isProduction: isProduction() });
  const releaseLock = await prepareAndLock(database, url);
  await database.ensureSchema();
  console.log(`[db] using ${database.location}`);
  const store = new ConfigStore({ db: database.db, dataDir });
  await store.init();

  // Reads PUBLIC_URL, so a bad one stops the boot.
  const appUrl = routerUrl(store.getSettings());
  const problem = setupProblem({ code: setupCode(), open: openSetup(), appUrl });
  if (problem !== undefined) {
    fatal(problem);
  }
  for (const warning of retiredVariableWarnings()) {
    console.warn(`[auth] ${warning}`);
  }
  // The old router token becomes an API key, so MCP clients configured with it keep working.
  const carried = await carryOverRouterTokens(database.db, store);
  for (const from of carried.imported) {
    const where = from === ImportedFrom.Env ? 'MCP_ROUTER_TOKEN' : 'the stored router token';
    console.log(`[auth] imported ${where} as an API key; clients configured with it keep working`);
  }
  // MCP_ROUTER_API_KEY is the key an orchestrator manages the router with, so it needs no one to sign in first.
  const environmentKey = await syncEnvironmentKey(database.db, envApiKey());
  const environmentKeyNotice = ENVIRONMENT_KEY_NOTICES[environmentKey];
  if (environmentKeyNotice !== null) {
    console.log(`[auth] ${environmentKeyNotice}`);
  }
  if (carried.wasAuthDisabled) {
    console.warn(
      '[auth] authEnabled is false in the settings, which no longer turns auth off: /mcp takes an API key, and the UI a ' +
        'sign-in. On a network you trust, turn on "Open /mcp without a key" in Settings to let MCP clients in without one.',
    );
  }
  const retired = await retireLocalAdmin(database.db);
  if (retired !== null) {
    console.warn(
      '[auth] the local admin of SECURE_LOCAL_NET is retired and signed out. ' +
        (retired === 'owner'
          ? 'It is the owner: sign in to it with a link from `node server/src/recover.ts`, then set its address.'
          : 'It is a user now; people sign in through a provider.'),
    );
  }
  const pinned = oidcConfig();
  await moveOldPairing(database.db, appUrl, pinned !== null);
  const auth = createAuth(database.db, {
    baseUrl: appUrl,
    pinned,
    setupGate: createSetupGate({ code: setupCode(), open: openSetup(), startedAt }),
  });
  // Writes the environment's provider's row, so a bad table stops the boot and not the first sign-in.
  const { providers } = await auth.api.listOidcProviders({ headers: new Headers() });

  const oauth = new OAuthService(store);
  const manager = new GatewayManager(() => store.getSettings(), oauth);
  // After a sign-in or sign-out, every connection of that server dials again with what is stored now.
  oauth.setOnChange((name) => manager.resetServer(name));
  await manager.reconcile(store.getServers(), store.getWorkspaces());
  reconcileOnChange({ store, manager });

  const port = listenPort(store.getSettings().port);
  // Unset binds all interfaces (Docker/LAN); set HOST=127.0.0.1 to restrict to localhost.
  const host = listenHost(store.getSettings().host);
  const instanceName = () => `${ROUTER_TITLE} on ${store.getSettings().instanceId ?? 'router'}`;
  // A router bound to loopback can't be reached from the LAN, so announcing it would only mislead.
  const isLanReachable = host === undefined || isLoopbackHost(host) === false;
  const advertiser = createAdvertiser({
    isWanted: () => store.getSettings().lanAdvertise && isLanReachable,
    options: () => ({ name: instanceName(), port }),
    log: (message) => console.log(`[discovery] ${message}`),
  });
  const lanServers = createLanServers({
    isWanted: () => store.getSettings().lanDiscovery,
    ownInstanceName: instanceName,
    ownPort: () => port,
    servers: () => store.getServers(),
    dismissed: () => store.getSettings().lanDismissed,
    onMoved: async (server, url) => {
      if (server.transport.type !== TRANSPORT_STREAMABLE_HTTP) {
        return;
      }
      await store.saveServer({ ...server, transport: { ...server.transport, url } });
      await manager.reconcile(store.getServers(), store.getWorkspaces());
    },
    log: (message) => console.log(`[discovery] ${message}`),
  });
  // A toggle in the UI writes the settings, so it arrives as a change.
  store.on('change', () => {
    void advertiser.sync();
    void lanServers.sync();
  });
  const cannotAdvertise = store.getSettings().lanAdvertise && isLanReachable === false;
  if (cannotAdvertise) {
    console.warn(`[discovery] lanAdvertise is on, but the router listens on ${host} only, so it is not announced`);
  }

  const { app, closeSessions } = createApp({
    store,
    manager,
    oauth,
    lanServers,
    db: database.db,
    auth,
  });
  const onListen = () => {
    console.log(`[server] listening on http://${host ?? 'localhost'}:${port} (data dir: ${dataDir})`);
    void logSignIn(auth, pinned, providers.length > 0);
    // After listen, so whoever finds the announcement can already read the catalog.
    void advertiser.sync();
    void lanServers.sync();
  };
  const httpServer = host ? app.listen(port, host, onListen) : app.listen(port, onListen);
  tuneInbound(httpServer);

  // The announcement goes first, so the goodbye is sent while the router can still answer. Held MCP streams end at the
  // drain deadline, so their clients read a clean end. The children go after the drain, once no request needs them,
  // and the database last, once nothing writes to it.
  stopOnSignals(httpServer, {
    before: async () => {
      await advertiser.close();
      await lanServers.close();
    },
    cutOff: closeSessions,
    after: async () => {
      await manager.stopAll();
      await database.close();
      // Last, so the last write is in before another router may start.
      await releaseLock();
    },
  });
}

/**
 * Waits for Postgres and checks it, then takes the lock that makes this router the only one using it. Exits with a
 * sentence when either is refused.
 *
 * @param database - The database, not yet migrated.
 * @param url - Its postgres:// URL.
 * @returns What lets the lock go.
 * @throws Error when the database fails in a way the operator wasn't told how to fix, with the cause attached.
 */
async function prepareAndLock(database: Database, url: string): Promise<ReleaseLock> {
  try {
    // Before migrating, so a Postgres that is too old is refused with nothing changed.
    await prepareDatabase(database.db, { url, isProduction: isProduction(), connectTimeoutMs: dbConnectTimeoutMs() });
    // Before migrating too, so two routers starting together never both migrate.
    return await holdDatabaseLock(url, isProduction(), (error) => {
      // Another router may hold the lock by now, so stop at once, writing nothing more.
      console.error(`[db] ${error.message}`);
      process.exit(1);
    });
  } catch (error) {
    if (error instanceof DatabaseBootError) {
      console.error(`[db] ${error.message}`);
      process.exit(1);
    }
    throw new Error(`[db] Could not use ${database.location}`, { cause: error });
  }
}

/**
 * Moves the pairing of a router before 4.0, and says what came of it.
 *
 * @param db - The database.
 * @param baseUrl - The router's address.
 * @param hasEnvProvider - Whether the environment names a provider.
 */
async function moveOldPairing(db: DB, baseUrl: string, hasEnvProvider: boolean): Promise<void> {
  const { move, reason } = await movePairing(db, { baseUrl, hasEnvProvider });
  if (move === PairingMove.Moved) {
    console.log('[auth] moved the paired OIDC provider to its new redirect URI');
  }
  if (move === PairingMove.Dropped) {
    console.warn(`[auth] the paired OIDC provider could not be moved, so pair it again: ${reason}`);
  }
  if (move === PairingMove.Deferred) {
    console.warn(`[auth] the paired OIDC provider could not be moved yet; the next start tries again: ${reason}`);
  }
}

/**
 * Says at boot how people sign in to the UI, how a new router is set up, and warns when nobody can sign in.
 *
 * @param auth - The auth instance.
 * @param pinned - The environment's provider, or null.
 * @param hasProvider - Whether there is any provider to sign in with.
 */
async function logSignIn(auth: Auth, pinned: OidcConfig | null, hasProvider: boolean): Promise<void> {
  const baseUrl = auth.options.baseURL;
  console.log(`[auth] router address ${baseUrl}; MCP clients and agents send an API key, made in Settings`);
  if (pinned !== null) {
    const redirectUri = oidcRedirectUri(baseUrl, OIDC_PROVIDER_ID);
    console.log(`[auth] sign-in with ${pinned.name} (${pinned.issuer}); redirect URI ${redirectUri}`);
  }
  const needsSetUp = (await isSetUp(auth)) === false;
  if (needsSetUp) {
    console.log(`[setup] ${setupNotice(auth.setupGate)}`);
    return;
  }
  const lacksProvider = hasProvider === false;
  if (lacksProvider) {
    console.warn(
      '[auth] no provider to sign in with: sign in with a link from `node server/src/recover.ts`, then pair one in ' +
        'Settings, or set OIDC_ISSUER, OIDC_CLIENT_ID and OIDC_CLIENT_SECRET.',
    );
  }
}

main().catch((err: unknown) => {
  console.error('[server] could not start:', err);
  process.exit(1);
});
