import { createAdvertiser } from '@cubicecho/mcp-discovery/mdns';
import { DatabaseBootError, prepareDatabase } from '@cubicecho/server-kit/db';
import { oidcRedirectUri, stopOnSignals } from '@cubicecho/server-kit/http';
import { TRANSPORT_STREAMABLE_HTTP } from '@mcp-router/shared';
import { endLocalAdmin } from './auth/admin.ts';
import { createAuthHost } from './auth/auth-host.ts';
import { ImportedFrom } from './auth/keys.ts';
import { carryOverRouterTokens } from './auth/router-token.ts';
import {
  databaseUrl,
  dbConnectTimeoutMs,
  dataDir as envDataDir,
  isProduction,
  listenHost,
  listenPort,
  OIDC_PROVIDER_ID,
  type OidcConfig,
  oidcConfig,
  publicLocalNetError,
  refuseBadAuthConfig,
  routerUrl,
  secureLocalNet,
} from './config/env.ts';
import { ConfigStore } from './config/store.ts';
import { type DB, openDatabase } from './db/client.ts';
import { createLanServers } from './discovery/lan-servers.ts';
import { GatewayManager } from './gateway/manager.ts';
import { reconcileOnChange } from './gateway/reconcile.ts';
import { createApp } from './http/app.ts';
import { tuneInbound } from './http/tuning.ts';
import { OAuthService } from './oauth/service.ts';
import { movePairing, PairingMove } from './sso/migrate.ts';

/** Hosts that only this machine can reach. */
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);

/**
 * Opens and migrates the database, loads the config, starts the gateway and the HTTP server, and arranges a graceful
 * stop on SIGTERM or SIGINT.
 */
async function main(): Promise<void> {
  // First, so a router with no Postgres fails with a sentence before anything opens.
  const url = databaseUrl();
  refuseBadAuthConfig();
  const dataDir = envDataDir();
  const database = openDatabase(url, { isProduction: isProduction() });
  try {
    // Before migrating, so a Postgres that is too old is refused with nothing changed.
    await prepareDatabase(database.db, {
      url,
      isProduction: isProduction(),
      connectTimeoutMs: dbConnectTimeoutMs(),
    });
  } catch (error) {
    if (error instanceof DatabaseBootError) {
      console.error(`[db] ${error.message}`);
      process.exit(1);
    }
    throw new Error(`[db] Could not use ${database.location}`, { cause: error });
  }
  await database.ensureSchema();
  console.log(`[db] using ${database.location}`);
  const store = new ConfigStore({ db: database.db, dataDir });
  await store.init();

  // Whoever opens the UI on a trusted network is the admin, so the router's address must be a private one.
  const exposed = publicLocalNetError(routerUrl(store.getSettings()));
  if (exposed !== undefined) {
    throw new Error(`[auth] ${exposed}`);
  }
  // The old router token becomes an API key, so MCP clients configured with it keep working.
  const carried = await carryOverRouterTokens(database.db, store);
  for (const from of carried.imported) {
    const where = from === ImportedFrom.Env ? 'MCP_ROUTER_TOKEN' : 'the stored router token';
    console.log(`[auth] imported ${where} as an API key; clients configured with it keep working`);
  }
  if (carried.wasAuthDisabled) {
    console.warn(
      '[auth] authEnabled is false in the settings, which no longer turns auth off: /mcp takes an API key, and the UI a ' +
        'sign-in. Set SECURE_LOCAL_NET=true on a private network to sign the UI in without a provider.',
    );
  }
  if (secureLocalNet() === false) {
    await endLocalAdmin(database.db);
  }
  const pinned = oidcConfig();
  await moveOldPairing(database.db, routerUrl(store.getSettings()), pinned !== null);
  const authHost = createAuthHost(database.db, { baseUrl: () => routerUrl(store.getSettings()), pinned });
  // Writes the environment's provider's row, so a bad table stops the boot and not the first sign-in.
  const { providers } = await authHost.current().api.listOidcProviders({ headers: new Headers() });
  // better-auth is built for one address: a new publicUrl needs a new instance. Sessions are rows, so nobody is signed out.
  store.on('change', () => authHost.refresh());

  const oauth = new OAuthService(store);
  const manager = new GatewayManager(() => store.getSettings(), oauth);
  // After a sign-in or sign-out, every connection of that server dials again with what is stored now.
  oauth.setOnChange((name) => manager.resetServer(name));
  await manager.reconcile(store.getServers(), store.getWorkspaces());
  reconcileOnChange({ store, manager });

  const port = listenPort(store.getSettings().port);
  // Unset binds all interfaces (Docker/LAN); set HOST=127.0.0.1 to restrict to localhost.
  const host = listenHost(store.getSettings().host);
  const instanceName = () => `MCP Router on ${store.getSettings().instanceId ?? 'router'}`;
  // A router bound to loopback can't be reached from the LAN, so announcing it would only mislead.
  const isLanReachable = host === undefined || LOOPBACK_HOSTS.has(host) === false;
  const advertiser = createAdvertiser({
    isWanted: () => store.getSettings().lanAdvertise && isLanReachable,
    options: () => ({ name: instanceName(), port }),
    log: (message) => console.log(`[discovery] ${message}`),
  });
  const lanServers = createLanServers({
    isWanted: () => store.getSettings().lanDiscovery,
    ownInstanceName: instanceName,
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
  if (store.getSettings().lanAdvertise && isLanReachable === false) {
    console.warn(`[discovery] lanAdvertise is on, but the router listens on ${host} only, so it is not announced`);
  }

  const app = createApp({
    store,
    manager,
    oauth,
    lanServers,
    db: database.db,
    authHost,
    trustedNetwork: secureLocalNet(),
  });
  const onListen = () => {
    console.log(`[server] listening on http://${host ?? 'localhost'}:${port} (data dir: ${dataDir})`);
    logSignIn(pinned, providers.length > 0, authHost.baseUrl());
    // After listen, so whoever finds the announcement can already read the catalog.
    void advertiser.sync();
    void lanServers.sync();
  };
  const httpServer = host ? app.listen(port, host, onListen) : app.listen(port, onListen);
  tuneInbound(httpServer);

  // The announcement goes first, so the goodbye is sent while the router can still answer. The children go after the
  // drain, once no request needs them, and the database last, once nothing writes to it.
  stopOnSignals(httpServer, {
    before: async () => {
      await advertiser.close();
      await lanServers.close();
    },
    after: async () => {
      await manager.stopAll();
      await database.close();
    },
  });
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
 * Says at boot how people sign in to the UI, and warns when nobody can.
 *
 * @param pinned - The environment's provider, or null.
 * @param hasProvider - Whether there is any provider to sign in with.
 * @param baseUrl - The router's address.
 */
function logSignIn(pinned: OidcConfig | null, hasProvider: boolean, baseUrl: string): void {
  console.log(`[auth] router address ${baseUrl}; MCP clients and agents send an API key, made in Settings`);
  if (secureLocalNet()) {
    console.warn(
      '[auth] SECURE_LOCAL_NET is on: whoever opens the UI is signed in as the local admin. Private networks only.',
    );
  }
  if (pinned !== null) {
    const redirectUri = oidcRedirectUri(baseUrl, OIDC_PROVIDER_ID);
    console.log(`[auth] sign-in with ${pinned.name} (${pinned.issuer}); redirect URI ${redirectUri}`);
  }
  if (hasProvider === false && secureLocalNet() === false) {
    console.warn(
      '[auth] no way to sign in to the UI yet: paste a setup URL from your OIDC provider on the login page, set ' +
        'OIDC_ISSUER, OIDC_CLIENT_ID and OIDC_CLIENT_SECRET, or set SECURE_LOCAL_NET=true on a private network.',
    );
  }
}

main().catch((err: unknown) => {
  console.error('[server] could not start:', err);
  process.exit(1);
});
