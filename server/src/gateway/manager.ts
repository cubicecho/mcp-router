import {
  type ElicitRequestParams,
  type ElicitResult,
  httpStatusFor,
  type McpConnection,
  McpPool,
  McpPoolError,
  type McpPoolErrorCode,
  type McpServerConfig,
  type McpServerState,
  type McpStatus,
  MINIMAL_CHILD_ENV,
  sameConnection,
} from '@cubicecho/agent-mcp-pool';
import { errorMessage } from '@cubicecho/server-kit/graphql';
import {
  type ActivityEntry,
  ISOLATION_HANDLE,
  ISOLATION_SHARED,
  type Isolation,
  type IsolationSettings,
  ROUTER_NAME,
  type ServerConfig,
  ServerRuntimeState,
  type ServerStatus,
  type SettingsFile,
  type StoredServer,
  type StoredWorkspace,
  TRANSPORT_STDIO,
  TRANSPORT_STREAMABLE_HTTP,
  type WorkspaceMember,
} from '@mcp-router/shared';
import { type Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { GATEWAY_DEFAULTS } from '../core/defaults.ts';
import { errorForStatus, httpUpstreamFailed } from '../core/errors.ts';
import { SERVER_VERSION } from '../core/version.ts';
import { outboundFetch } from '../http/tuning.ts';
import type { RemoteAuth } from '../oauth/service.ts';
import { ActivityLog, type ActivityRecord } from './activity-log.ts';
import { HandleError, HandleLedger, handleInstanceKey } from './handles.ts';
import type { Handshake } from './handshake.ts';
import { forwardElicitation, InFlightLedger } from './in-flight.ts';
import { type InstanceKey, isBaseServerKey, type ScopedServer, workspaceInstanceKey } from './instance-key.ts';
import { McpNotification } from './mcp-method.ts';
import { SubscriptionLedger } from './subscriptions.ts';
import type { UpstreamCaller, UpstreamNotification } from './upstream.ts';

/** The pool's word for a stdio connection. */
const POOL_TRANSPORT_STDIO = 'stdio' as const;
/** The pool's word for a streamable-HTTP connection. */
const POOL_TRANSPORT_HTTP = 'http' as const;
/** The pool's status of a connection that is up. */
const POOL_STATUS_READY = 'ready' satisfies McpStatus;

/**
 * What the router keeps per managed instance, beside what the pool holds.
 *
 * @remarks
 * The pool's own `state()` row is the connection: status, pid, start time, the last error. None of this is: `config`
 * is this repo's discriminated-union shape rather than the flat row the pool was handed, and the call bookkeeping is
 * counted from proxied traffic the pool never sees.
 */
interface ServerMeta {
  /** The instance's effective config: its server's, with a workspace member's overrides applied. */
  config: StoredServer;
  /** Tool count from the last proxied `tools/list`; cleared when the connection is restarted. */
  toolCount?: number;
  /**
   * What the downstream said at its last connect.
   *
   * @remarks
   * Kept because the proxy `Server` that re-emits it is built when a client initializes, which for an aggregate is
   * long before most members have spawned. Cleared with the config it was read under: a server whose command or env
   * changed is a different server, and stale guidance is worse than none.
   */
  handshake?: Handshake;
  /** Count of proxied calls recorded via recordActivity this process (reset on restart). */
  callCount: number;
  /** ISO timestamp of the most recent recorded call. */
  lastCalledAt?: string;
}

/**
 * Resolves the downstream config for a server as used by a workspace: the base config with the overrides applied.
 *
 * @param base - The server's own config; not mutated.
 * @param member - The overrides: `env` and `headers` merge over the base, the rest replace it.
 * @param workspace - The owning workspace; when it is disabled, so is the result.
 * @returns A config under the base server's `id` and `name`, enabled only when both the workspace and the member are.
 *
 * @remarks
 * Keeping the base `name` leaves aggregate tool namespacing unaffected. `args` applies to a stdio server only, and
 * `url` and `headers` to a streamable-http one.
 */
function resolveMemberConfig(base: StoredServer, member: WorkspaceMember, workspace: StoredWorkspace): StoredServer {
  return {
    ...base,
    enabled: workspace.enabled && (member.enabled ?? true),
    transport: memberTransport(base.transport, member),
    env: member.env ? { ...base.env, ...member.env } : base.env,
    forwardCaller: member.forwardCaller ?? base.forwardCaller,
    forwardHeaders: member.forwardHeaders ?? base.forwardHeaders,
  };
}

/**
 * Applies a workspace member's connection overrides to its base server's transport.
 *
 * @param transport - The base server's transport; not mutated.
 * @param member - `args` replaces a stdio server's; `url` replaces and `headers` merge over a streamable-http one's.
 * @returns The transport the member's instance connects with.
 */
function memberTransport(transport: ServerConfig['transport'], member: WorkspaceMember): ServerConfig['transport'] {
  if (transport.type === TRANSPORT_STDIO) {
    return member.args ? { ...transport, args: member.args } : transport;
  }
  const overridesNothing = !member.headers && !member.url;
  if (overridesNothing) {
    return transport;
  }
  return {
    ...transport,
    url: member.url ?? transport.url,
    headers: member.headers ? { ...transport.headers, ...member.headers } : transport.headers,
  };
}

/**
 * Maps the connection half of a server config onto one arm of the pool's own `transport` union (pool 3.0).
 *
 * @param config - The server config.
 * @param [base] - The base server's config, when `config` is a workspace instance of it.
 * @param [remoteAuth] - Supplies the OAuth provider a remote server signs its requests with.
 * @returns The stdio or http connection fields.
 *
 * @remarks
 * `env` goes on the stdio arm only: it is a child's environment, and a remote server has no child to hand it to. A
 * workspace instance signs in as its base server, but only while its URL is on the same origin: a token sent to a
 * workspace's other URL would be handed to a server it was not issued for.
 */
function toConnection(config: StoredServer, base?: StoredServer, remoteAuth?: RemoteAuth): McpConnection {
  const { transport } = config;
  if (transport.type === TRANSPORT_STDIO) {
    return {
      transport: POOL_TRANSPORT_STDIO,
      command: transport.command,
      args: transport.args,
      cwd: transport.cwd,
      env: config.env,
    };
  }
  const baseTransport = (base ?? config).transport;
  const sameOrigin =
    baseTransport.type === TRANSPORT_STREAMABLE_HTTP &&
    new URL(baseTransport.url).origin === new URL(transport.url).origin;
  const signsIn = remoteAuth !== undefined && sameOrigin;
  return {
    transport: POOL_TRANSPORT_HTTP,
    url: transport.url,
    headers: transport.headers,
    ...(signsIn ? { authProvider: remoteAuth.providerFor(config.id) } : {}),
  };
}

/**
 * Builds the pool row for one managed instance.
 *
 * @param key - Becomes the row's id: a base server's id, or a workspace member's {@link workspaceInstanceKey}.
 * @param config - The instance's effective config.
 * @param settings - Supplies the connect timeout, and the idle timeout a stdio server without its own falls back to.
 * @param base - The base server's config, when `config` is a workspace instance of it.
 * @param remoteAuth - Supplies the OAuth provider a remote server signs its requests with.
 * @param isHandleInstance - Whether the row is a session handle's instance, which the handle's own idle clock closes.
 * @returns The row. A remote server's idle timeout is 0, the pool's "never", and so is a handle instance's: reaping it
 * would drop the state the handle exists to keep while the handle still reads as live.
 *
 * @remarks
 * Keying by instance makes a workspace member an entry of its own with its own child, independent of the base
 * server's. `slug` is left unset and never read: the pool indexes no tools here (see `indexTools` below) and
 * `gateway/naming.ts` owns namespacing.
 */
function toPoolConfig(
  key: InstanceKey,
  config: StoredServer,
  settings: SettingsFile,
  base: StoredServer | undefined,
  remoteAuth: RemoteAuth | undefined,
  isHandleInstance: boolean,
): McpServerConfig {
  const isReaped = config.transport.type === TRANSPORT_STDIO && isHandleInstance === false;
  return {
    id: key,
    label: config.displayName ?? config.name,
    enabled: config.enabled,
    ...toConnection(config, base, remoteAuth),
    // After the spread, so `toConnection` cannot set it. Only a stdio child is reaped (0 is the pool's "never").
    idleTimeoutMs: isReaped ? (config.idleTimeoutMs ?? settings.idleTimeoutMs) : 0,
    // Bounds spawn plus initialize, so a server that starts and never speaks fails the request that woke it.
    connectTimeoutMs: settings.connectTimeoutMs,
    // Unread by the pool, since the proxies call through `use()`; set so the row says what they send.
    callTimeoutMs: callTimeoutFor(config, settings),
  };
}

/**
 * Resolves how long one proxied `tools/call` to an instance may take.
 *
 * @param config - The instance's effective config; a workspace instance carries its base server's override.
 * @param settings - Supplies the default.
 * @returns The server's own `callTimeoutMs`, else the router's, in ms.
 */
function callTimeoutFor(config: ServerConfig, settings: SettingsFile): number {
  return config.callTimeoutMs ?? settings.callTimeoutMs;
}

/**
 * Lists the instances the config asks for: every server's own, and every workspace member's.
 *
 * @param configs - Every base server; each is keyed by its id.
 * @param workspaces - Every workspace; a member whose server is not in `configs` is skipped.
 * @returns Each instance's effective config, by instance key. Session handles' instances are not in it.
 */
function desiredBases(configs: StoredServer[], workspaces: StoredWorkspace[]): Map<InstanceKey, StoredServer> {
  const byId = new Map(configs.map((c) => [c.id, c]));
  const desired = new Map<InstanceKey, StoredServer>(byId);
  for (const workspace of workspaces) {
    for (const [serverId, member] of Object.entries(workspace.members)) {
      const base = byId.get(serverId);
      if (!base) {
        continue; // member references a server that no longer exists
      }
      desired.set(workspaceInstanceKey(workspace.id, serverId), resolveMemberConfig(base, member, workspace));
    }
  }
  return desired;
}

/**
 * Tells whether two configs differ in a way that restarts the downstream connection.
 *
 * @param a - The config in force.
 * @param b - The config about to replace it.
 * @returns True when the pool's own `sameConnection`, which decides the restart, says the two differ.
 *
 * @remarks
 * Asked so the state read from the old child (tool count, handshake) is dropped when the pool replaces it.
 */
function needsRestart(a: StoredServer, b: StoredServer): boolean {
  return !sameConnection(connectionRow(a), connectionRow(b));
}

/**
 * Builds the row `sameConnection` compares: the connection fields and `enabled`, with the identity left blank.
 *
 * @param config - The server config.
 * @returns A pool row with an empty id and label.
 */
function connectionRow(config: StoredServer): McpServerConfig {
  return { id: '', label: '', enabled: config.enabled, ...toConnection(config) };
}

/** How the management API words one of the pool's refusals, and what it adds to it. */
interface Refusal {
  /** The one-line message, naming the server by its own name. */
  message: (name: string) => string;
  /** Whether the pool's detail (a child's stderr tail) is passed on. */
  showsDetail: boolean;
  /** Whether a remote server that wants a sign-in is told to sign in instead. */
  mayNeedSignIn: boolean;
}

/** A refusal read as a failed connect: `client()` and `use()` throw only the first four codes, and the rest read so. */
const FAILED_CONNECT: Refusal = {
  message: (name) => `Failed to connect to server "${name}"`,
  showsDetail: true,
  mayNeedSignIn: false,
};

/**
 * Each of the pool's refusal codes, as the management API answers it.
 *
 * @remarks
 * A server that does not exist or is off has no stderr worth showing. `backoff` and `connect-failed` are where a
 * remote server that wants a sign-in ends up, since the retry a 503 promises will not help it.
 */
const REFUSAL_BY_CODE = {
  'unknown-server': {
    message: (name) => `Unknown server "${name}": check the name, or install it in MCP Router`,
    showsDetail: false,
    mayNeedSignIn: false,
  },
  disabled: {
    message: (name) => `Server "${name}" is disabled: enable it (or its workspace) in MCP Router to use it`,
    showsDetail: false,
    mayNeedSignIn: false,
  },
  backoff: {
    message: (name) => `Server "${name}" crashed recently; retrying is backed off. Restart it in MCP Router to try now`,
    showsDetail: true,
    mayNeedSignIn: true,
  },
  'connect-failed': { ...FAILED_CONNECT, mayNeedSignIn: true },
  'unknown-tool': FAILED_CONNECT,
  'out-of-scope': FAILED_CONNECT,
  'no-configs': FAILED_CONNECT,
  'tool-error': FAILED_CONNECT,
  'invalid-arguments': FAILED_CONNECT,
  timeout: FAILED_CONNECT,
  aborted: FAILED_CONNECT,
  unsupported: FAILED_CONNECT,
} satisfies Record<McpPoolErrorCode, Refusal>;

/** How the pool's connection status reads on this API. `disabled` and `idle` are both "no child, nothing wrong". */
const RUNTIME_STATE: Record<McpStatus, ServerRuntimeState> = {
  disabled: ServerRuntimeState.Stopped,
  idle: ServerRuntimeState.Stopped,
  connecting: ServerRuntimeState.Starting,
  ready: ServerRuntimeState.Running,
  error: ServerRuntimeState.Error,
};

/**
 * Joins the router's bookkeeping with the pool's connection row into the status the API reports.
 *
 * @param meta - The config and call bookkeeping.
 * @param state - The pool's row; undefined reads as stopped.
 * @param [remoteAuth] - For a remote server's sign-in.
 * @returns The status, with the pool's empty-string "no error" reported as absent, and the config without its OAuth
 * tokens. A server that is not running because its last connect stopped at a login reads `needs-auth`.
 */
function toStatus(meta: ServerMeta, state: McpServerState | undefined, remoteAuth?: RemoteAuth): ServerStatus {
  const { oauth: _secret, ...config } = meta.config;
  const runtime = state ? RUNTIME_STATE[state.status] : ServerRuntimeState.Stopped;
  const blocked =
    (runtime === ServerRuntimeState.Error || runtime === ServerRuntimeState.Stopped) &&
    meta.config.enabled &&
    remoteAuth?.requiresSignIn(meta.config.id) === true;
  const oauth = remoteAuth?.status(meta.config);
  return {
    config,
    ...(oauth ? { oauth } : {}),
    state: blocked ? ServerRuntimeState.NeedsAuth : runtime,
    pid: state?.pid,
    startedAt: state?.startedAt,
    // The pool reports "no error" as an empty string; this API reports it as absent.
    lastError: state?.error || undefined,
    toolCount: meta.toolCount,
    callCount: meta.callCount,
    lastCalledAt: meta.lastCalledAt,
  };
}

/**
 * One downstream MCP client per managed instance, over `@cubicecho/agent-mcp-pool`.
 *
 * @remarks
 * The pool owns the lifecycle: reconciling rows against live children, lazy spawn on first use, idle reap, crash
 * backoff, and the notification relay. What stays here is what the pool has no view of: this repo's config shape, the
 * workspace-scoped instance keys, the proxied-call activity log, and the HTTP status codes a refusal is answered with.
 */
export class GatewayManager {
  private readonly pool: McpPool;
  private readonly getSettings: () => SettingsFile;
  private readonly meta = new Map<InstanceKey, ServerMeta>();
  private readonly activity = new ActivityLog();
  private readonly subscriptions = new SubscriptionLedger();
  private readonly inFlight = new InFlightLedger();
  private readonly handles: HandleLedger;
  private readonly remoteAuth?: RemoteAuth;
  /** The config last reconciled to, kept so opening or closing a handle can sync the pool again. */
  private configs: StoredServer[] = [];
  /** The workspaces last reconciled to. */
  private workspaces: StoredWorkspace[] = [];

  /**
   * Builds a manager with no instances; `reconcile` gives it some.
   *
   * @param getSettings - Read on every reconcile, for the timeouts that can change while the router runs.
   * @param [remoteAuth] - OAuth sign-in for remote servers; without it a remote authenticates by its headers alone.
   * @param [isolation] - Session-handle settings replacing `ISOLATION_DEFAULTS`.
   */
  constructor(getSettings: () => SettingsFile, remoteAuth?: RemoteAuth, isolation: Partial<IsolationSettings> = {}) {
    this.getSettings = getSettings;
    this.remoteAuth = remoteAuth;
    this.handles = new HandleLedger((key) => this.retireInBackground([key]), isolation);
    this.pool = new McpPool({
      clientName: ROUTER_NAME,
      // With `clientName`, all a dialled server learns about its caller.
      clientVersion: SERVER_VERSION,
      // Spawn on first use rather than at boot: most of the dozens of installed servers sit idle.
      lazy: true,
      // The router never reads the pool's index; draining it would cost a round trip per page on every cold connect.
      indexTools: false,
      // A child gets this allowlist plus its own env, never the router's: an MCP server is third-party code.
      childEnv: MINIMAL_CHILD_ENV,
      crashBackoffMs: GATEWAY_DEFAULTS.crashBackoffMs,
      // Declared for every shared connection, since no one session's client can decide it; a question no session can
      // answer is declined, which a server handles, where an undeclared capability is one it never asks through.
      onElicit: (key, params, { signal }) => this.elicit(key, params, signal),
      // The pool's own keep-alive, at the idle time HTTP_OUTBOUND_KEEP_ALIVE_TIMEOUT_MS names.
      fetch: outboundFetch(),
      // `refreshMs` is inert without an index. `pingAfterMs` keeps its default, so a use after five quiet minutes
      // pings first and finds a dropped remote session before a call spends its timeout on it.
    });
    this.pool.onNotification((key, notification) => this.relayPinnedLog(key, notification));
  }

  /**
   * Sends a downstream log line to the one upstream request it can be pinned on, on that request's own stream.
   *
   * @param key - The instance that logged.
   * @param notification - Any downstream notification; only a log line with a sole upstream request in flight is sent.
   *
   * @remarks
   * Tied to the request rather than pushed to its session, so it reaches a 2026-07-28 client too, which has no other
   * stream to hear it on. `onNotification` keeps such a line from everyone else.
   */
  private relayPinnedLog(key: InstanceKey, notification: UpstreamNotification): void {
    const isLog = notification.method === McpNotification.Message;
    const owner = isLog ? this.inFlight.sole(key)?.caller : undefined;
    owner?.notify(notification).catch((err: unknown) => {
      console.warn(`[gateway] failed to relay a log line from "${key}": ${errorMessage(err)}`);
    });
  }

  /**
   * Sync managed instances with the given server + workspace configs: drop removed, restart changed, add new.
   *
   * @param configs - Every base server; each is keyed by its id.
   * @param [workspaces] - Every workspace; a member whose server is not in `configs` is skipped.
   *
   * @remarks
   * Each workspace member gets its own instance keyed `w:<workspace id>:<server id>` with the workspace's overrides applied, so a
   * workspace can run a server independently of its global state. Awaiting it is what makes a write visible to the
   * read that follows: the pool serializes reconciles behind whatever it is already doing.
   */
  async reconcile(configs: StoredServer[], workspaces: StoredWorkspace[] = []): Promise<void> {
    this.configs = configs;
    this.workspaces = workspaces;
    const bases = desiredBases(configs, workspaces);
    await this.endSessions(this.dropStaleHandles(bases));
    await this.sync(bases);
  }

  /**
   * Forgets the session handles whose instance would no longer be the one they were opened on.
   *
   * @param bases - The instances the new config asks for.
   * @returns The instance keys of the handles forgotten.
   *
   * @remarks
   * A handle goes when its instance is removed or disabled, when its server stops being `isolation: 'handle'`, and
   * when its connection changes: the pool would restart the handle's instance anyway, and a handle that silently lost
   * its state is worse than one the model is told to open again.
   */
  private dropStaleHandles(bases: Map<InstanceKey, StoredServer>): InstanceKey[] {
    return this.handles.forgetWhere((base) => {
      const next = bases.get(base);
      const current = this.meta.get(base)?.config;
      const isGone = next === undefined || next.enabled === false || next.isolation !== ISOLATION_HANDLE;
      const isChanged = current !== undefined && next !== undefined && needsRestart(current, next);
      return isGone || isChanged;
    });
  }

  /**
   * Syncs the pool with the config last reconciled to and the session handles open now.
   *
   * @param [bases] - The instances the config asks for; worked out again from the last reconcile when left out.
   * @returns Resolves once the pool has caught up.
   */
  private async sync(bases = desiredBases(this.configs, this.workspaces)): Promise<void> {
    const desired = new Map(bases);
    const handleKeys = new Set<InstanceKey>();
    for (const { key, base } of this.handles.instances()) {
      const config = bases.get(base);
      if (config) {
        desired.set(key, config);
        handleKeys.add(key);
      }
    }
    for (const [key, meta] of this.meta) {
      const next = desired.get(key);
      if (!next) {
        this.meta.delete(key);
        this.activity.clear(key);
        this.subscriptions.forget(key);
        continue;
      }
      if (needsRestart(meta.config, next)) {
        // The pool is about to replace the child; a count and a handshake read
        // from the old one stop being true at the same moment.
        meta.toolCount = undefined;
        meta.handshake = undefined;
      }
      meta.config = next;
    }
    for (const [key, config] of desired) {
      const isNew = this.meta.has(key) === false;
      if (isNew) {
        this.meta.set(key, { config, callCount: 0 });
      }
    }
    const settings = this.getSettings();
    const byId = new Map(this.configs.map((c) => [c.id, c]));
    await this.pool.sync(
      [...desired].map(([key, config]) =>
        toPoolConfig(key, config, settings, byId.get(config.id), this.remoteAuth, handleKeys.has(key)),
      ),
    );
  }

  /**
   * Ends the downstream sessions of handle instances the ledger has already forgotten, then drops their rows.
   *
   * @param keys - The handle instances.
   *
   * @remarks
   * Not awaited: a handle expires on a timer, and there is no request to answer.
   */
  private retireInBackground(keys: InstanceKey[]): void {
    this.endSessions(keys)
      .then(() => this.sync())
      .catch((err: unknown) => {
        console.warn(`[gateway] closing an expired session handle failed: ${errorMessage(err)}`);
      });
  }

  /**
   * Ends the downstream sessions of instances about to be dropped.
   *
   * @param keys - The instances.
   * @returns Resolves once each connected one has been told; a failure is logged, never thrown.
   *
   * @remarks
   * The pool closes a dropped row's client without ending its 2025 session, so a remote server would keep what the
   * session held (a browser context) until its own timeout. Ending it here frees that at once. An instance that is not
   * connected has no session to end and is not dialled for one.
   */
  private async endSessions(keys: InstanceKey[]): Promise<void> {
    const state = this.connectionState();
    const connected = keys.filter((key) => state.get(key)?.status === POOL_STATUS_READY);
    await Promise.all(
      connected.map(async (key) => {
        try {
          const { transport } = await this.pool.client(key);
          if (transport instanceof StreamableHTTPClientTransport) {
            await transport.terminateSession();
          }
        } catch (err) {
          console.warn(`[gateway] ending the downstream session of "${key}" failed: ${errorMessage(err)}`);
        }
      }),
    );
  }

  /**
   * Reads how an instance's callers share it.
   *
   * @param key - The instance.
   * @returns Its server's `isolation`; `shared` for an unknown instance.
   */
  isolation(key: InstanceKey): Isolation {
    return this.meta.get(key)?.config.isolation ?? ISOLATION_SHARED;
  }

  /**
   * Reads which client request headers an instance is sent with its caller.
   *
   * @param key - The instance.
   * @returns The header names, in lower case; null when the instance is not told its caller, or is unknown.
   *
   * @remarks
   * Read per request, so an edit applies to the next one without a restart.
   */
  forwardedHeaders(key: InstanceKey): readonly string[] | null {
    const config = this.meta.get(key)?.config;
    return config?.forwardCaller ? config.forwardHeaders : null;
  }

  /**
   * Opens a session handle on an instance, with an instance of its own behind it.
   *
   * @param key - The instance, whose server must be `isolation: 'handle'` and enabled.
   * @param owner - Who opens it; nobody else may use it.
   * @returns The handle. Its instance connects on its first call.
   * @throws {@link HandleError} when the instance is not isolated by handle, is disabled, or has too many open.
   */
  async openHandle(key: InstanceKey, owner: string): Promise<string> {
    const config = this.meta.get(key)?.config;
    const name = config?.name ?? key;
    if (config?.enabled !== true) {
      throw new HandleError(`Server "${name}" is disabled: enable it in MCP Router to use it.`);
    }
    if (config.isolation !== ISOLATION_HANDLE) {
      throw new HandleError(`Server "${name}" does not hand out sessions: its isolation is "${config.isolation}".`);
    }
    const handle = this.handles.open(key, owner);
    await this.sync();
    return handle;
  }

  /**
   * Closes a session handle and its instance.
   *
   * @param key - The instance the handle was opened on.
   * @param handle - The handle.
   * @param owner - Who closes it.
   * @throws {@link HandleError} for a handle the caller may not use.
   */
  async closeHandle(key: InstanceKey, handle: string, owner: string): Promise<void> {
    this.handles.close(key, handle, owner);
    await this.endSessions([handleInstanceKey(key, handle)]);
    await this.sync();
  }

  /**
   * Runs one downstream request against a session handle's own instance.
   *
   * @typeParam T - What the request resolves to.
   * @param key - The instance the handle was opened on.
   * @param handle - The handle; using it restarts its idle clock.
   * @param owner - Who sends it.
   * @param run - The request.
   * @param [caller] - The upstream request it is made for, as for {@link withClient}.
   * @returns What `run` resolved to.
   * @throws {@link HandleError} for a handle the caller may not use; otherwise as {@link withClient}.
   */
  async withHandle<T>(
    key: InstanceKey,
    handle: string,
    owner: string,
    run: (client: Client) => Promise<T>,
    caller?: UpstreamCaller,
  ): Promise<T> {
    return this.withClient(this.handles.resolve(key, handle, owner), run, caller);
  }

  /**
   * Connect (spawning if needed) and return the downstream client for the given instance key.
   *
   * @param key - A base server's id, or a workspace instance's {@link workspaceInstanceKey}.
   * @returns The connected client.
   * @throws 404 for an unknown or disabled instance, 503 while backed off after a crash, 502 when it won't connect.
   */
  async getClient(key: InstanceKey): Promise<Client> {
    let client: Client;
    try {
      client = await this.pool.client(key);
    } catch (cause) {
      this.fail(key, cause);
    }
    this.observe(key, client);
    return client;
  }

  /**
   * Keep what the downstream said about itself in the handshake `client` came from.
   *
   * @param key - The instance; an unknown one is ignored.
   * @param client - The connected client, read for its instructions and server capabilities.
   *
   * @remarks
   * Read on every use rather than only on the connects: these are field accesses, and there is no event to hang them
   * off, since the pool reaps, respawns and redials on its own and each of those is a fresh handshake.
   */
  private observe(key: InstanceKey, client: Client): void {
    const meta = this.meta.get(key);
    if (meta) {
      meta.handshake = { instructions: client.getInstructions(), capabilities: client.getServerCapabilities() };
    }
  }

  /**
   * Run one downstream request against the instance's client, redialling if its session turns out to be dropped.
   *
   * @typeParam T - What the request resolves to.
   * @param key - The instance to reach.
   * @param run - The request. Called a second time, with the new client, after a redial.
   * @param [caller] - The upstream request it is made for: while it is the only request in flight on the instance, the
   * server's log lines and questions go to that request alone (see `InFlightLedger`).
   * @returns What `run` resolved to; what it rejects with is rethrown untouched.
   * @throws A refusal by the pool, as `getClient` throws it.
   *
   * @remarks
   * The redial is the pool's (`McpPool.use`): a remote server that restarts or reclaims a session answers every later
   * request `404` or `400` without closing anything, so the row stays `ready` and is never reaped. Both are refusals
   * before dispatch, which is what makes the second attempt safe for a `tools/call`.
   */
  async withClient<T>(key: InstanceKey, run: (client: Client) => Promise<T>, caller?: UpstreamCaller): Promise<T> {
    try {
      return await this.inFlight.track(key, caller, () =>
        this.pool.use(key, (client) => {
          this.observe(key, client);
          return run(client);
        }),
      );
    } catch (cause) {
      // Only the pool's own refusals are rewritten; whatever `run` rejected with is the caller's.
      this.fail(key, cause);
    }
  }

  /**
   * Answers a downstream's `elicitation/create` through the session whose request caused it.
   *
   * @param key - The instance that asked.
   * @param params - The question, forwarded untouched.
   * @param signal - Aborts when the downstream gives up on it.
   * @returns The session's answer; `decline` when no one request can be named, it has no 2025 session to ask through,
   * or its client cannot answer.
   *
   * @remarks
   * Bounded by the instance's call timeout, the clock the call that caused it is on anyway: a person answering takes
   * the time a tool would otherwise spend running.
   */
  private elicit(key: InstanceKey, params: ElicitRequestParams, signal: AbortSignal): Promise<ElicitResult> {
    return forwardElicitation(this.inFlight.sole(key), params, signal, this.callTimeoutMs(key));
  }

  /**
   * Resolves how long one proxied `tools/call` to an instance may take.
   *
   * @param key - The instance.
   * @returns Its server's `callTimeoutMs`, else the router's; the router's for an unknown instance.
   *
   * @remarks
   * Read at call time, from the settings as they stand, so an edited timeout applies to the next call.
   */
  callTimeoutMs(key: InstanceKey): number {
    const settings = this.getSettings();
    const meta = this.meta.get(key);
    return meta ? callTimeoutFor(meta.config, settings) : settings.callTimeoutMs;
  }

  /**
   * Notes that a session holds a subscription on an instance.
   *
   * @param key - The instance subscribed on.
   * @param uri - The URI as the downstream knows it.
   * @param session - The holder: the 2025 session's id.
   */
  holdSubscription(key: InstanceKey, uri: string, session: string): void {
    this.subscriptions.hold(key, uri, session);
  }

  /**
   * Lets go of a session's subscription on an instance.
   *
   * @param key - The instance.
   * @param uri - The URI as the downstream knows it.
   * @param session - The holder.
   * @returns True when no session holds the URI any longer, so the unsubscribe should be forwarded.
   */
  releaseSubscription(key: InstanceKey, uri: string, session: string): boolean {
    return this.subscriptions.release(key, uri, session);
  }

  /**
   * Lets go of everything a closing session held, unsubscribing downstream from what it was the last holder of.
   *
   * @param session - The holder: the closed 2025 session's id.
   *
   * @remarks
   * Best-effort and not awaited: the session is already gone, so a failure has nobody to answer and is logged. An
   * instance that is not connected is left alone, since spawning a child to unsubscribe it from what a respawn
   * already forgot would be a cost for nothing.
   */
  releaseSubscriptions(session: string): void {
    const freed = this.subscriptions.releaseAll(session);
    if (freed.length === 0) {
      return;
    }
    const state = this.connectionState();
    for (const { key, uri } of freed) {
      const isDisconnected = state.get(key)?.status !== POOL_STATUS_READY;
      if (isDisconnected) {
        continue;
      }
      // Counted like any request, so a question asked while it runs is not pinned on another session's call.
      this.inFlight
        .track(key, undefined, () => this.pool.use(key, (client) => client.unsubscribeResource({ uri })))
        .catch((err: unknown) => {
          console.warn(`[gateway] failed to unsubscribe "${key}" from "${uri}": ${errorMessage(err)}`);
        });
    }
  }

  /**
   * Reads what the downstream said at its last connect, without connecting.
   *
   * @param key - The instance.
   * @returns The handshake; empty when the instance is unknown or has not connected since its connection last changed.
   *
   * @remarks
   * The aggregate endpoint asks this for every member while a client is initializing, and spawning a dozen children
   * to write a preamble the session may never act on is not a trade worth making.
   */
  handshake(key: InstanceKey): Handshake {
    return this.meta.get(key)?.handshake ?? {};
  }

  /**
   * Drop an instance's connection and dial it again.
   *
   * @param key - The instance to restart.
   * @returns The new client.
   * @throws As `getClient` does; a restart that fails is a 502 carrying the child's stderr.
   *
   * @remarks
   * `stop` rather than the pool's `reconnect`: `stop` clears the row's error and backoff, so the `getClient` after it
   * is the dial. `reconnect` dials itself (pool 2.2.0), so a failed restart lands in a backoff it just started and
   * answers 503 "crashed recently", naming a crash the operator just asked to be retried.
   */
  async restart(key: InstanceKey): Promise<Client> {
    await this.pool.stop(key);
    return this.getClient(key);
  }

  /**
   * Drops every connection of a server — its own and its workspace instances' — so the next use dials again.
   *
   * @param serverId - The base server's id.
   *
   * @remarks
   * After a sign-in or sign-out. `stop` rather than a dial: it clears the backoff the failed, unauthorized connect left,
   * and an instance nobody is using has no reason to connect now.
   */
  async resetServer(serverId: string): Promise<void> {
    const keys = [...this.meta].filter(([, meta]) => meta.config.id === serverId).map(([key]) => key);
    await Promise.all(keys.map((key) => this.pool.stop(key)));
  }

  /**
   * Re-throw one of the pool's refusals as the status this API answers it with.
   *
   * @param key - The instance, named in the message by its server name.
   * @param cause - What was caught.
   * @throws An HttpError with the pool's status for an McpPoolError; anything else is rethrown untouched.
   *
   * @remarks
   * The status is the pool's `httpStatusFor`, so it cannot drift from the other gateways; the wording is the router's
   * own (`REFUSAL_BY_CODE`), shown by the UI. A remote that wants a sign-in is a 502 either way, since the retry a 503
   * promises will not help it.
   */
  private fail(key: InstanceKey, cause: unknown): never {
    const isOtherFailure = cause instanceof McpPoolError === false;
    if (isOtherFailure) {
      throw cause;
    }
    const config = this.meta.get(key)?.config;
    const name = config?.name ?? key;
    const refusal = REFUSAL_BY_CODE[cause.code];
    const needsSignIn =
      refusal.mayNeedSignIn && config !== undefined && this.remoteAuth?.requiresSignIn(config.id) === true;
    if (needsSignIn) {
      throw httpUpstreamFailed(
        `Server "${name}" needs you to sign in`,
        'Open the server in MCP Router and choose Sign in.',
        { cause },
      );
    }
    const detail = refusal.showsDetail ? cause.detail : undefined;
    throw errorForStatus(httpStatusFor(cause.code), refusal.message(name), detail, { cause });
  }

  /**
   * Reads the pool's connection rows.
   *
   * @returns The rows by instance key, without their secrets: nothing here reads a row's config.
   */
  private connectionState(): Map<InstanceKey, McpServerState> {
    return new Map(this.pool.state().map((row) => [row.id, row]));
  }

  /**
   * Reports one instance's config, connection state and call bookkeeping.
   *
   * @param key - The instance.
   * @returns The status, or undefined for an instance this manager does not hold.
   */
  status(key: InstanceKey): ServerStatus | undefined {
    const meta = this.meta.get(key);
    return meta ? toStatus(meta, this.connectionState().get(key), this.remoteAuth) : undefined;
  }

  /**
   * Reports every base server's status.
   *
   * @returns The statuses sorted by server name; workspace instances are left out.
   */
  statusAll(): ServerStatus[] {
    const state = this.connectionState();
    // Only base servers are exposed as "servers"; workspace-scoped instances are an internal detail.
    return [...this.meta]
      .filter(([key]) => isBaseServerKey(key))
      .map(([key, meta]) => toStatus(meta, state.get(key), this.remoteAuth))
      .sort((a, b) => a.config.name.localeCompare(b.config.name));
  }

  /**
   * Counts the base servers with a live connection.
   *
   * @returns How many are `ready`; workspace instances are not counted.
   */
  runningCount(): number {
    return this.pool.state().filter((row) => isBaseServerKey(row.id) && row.status === POOL_STATUS_READY).length;
  }

  /**
   * Subscribe to downstream server→client notifications.
   *
   * @param listener - Called with the instance key and the raw notification, for every instance.
   * @returns An unsubscribe function.
   *
   * @remarks
   * Used by the MCP endpoints to relay list_changed / resources/updated / log messages to their upstream clients. It
   * survives downstream respawns because the pool re-installs the handler on every connect. A log message that arrives
   * while one upstream request is the only one in flight on its instance is that request's, sent on its own stream
   * (`relayPinnedLog`), and kept from every listener; one no request can be named for goes to every listener, as it
   * always did.
   */
  onNotification(listener: (key: InstanceKey, notification: UpstreamNotification) => void): () => void {
    return this.pool.onNotification((key, notification) => {
      const isPinnedLog =
        notification.method === McpNotification.Message && this.inFlight.sole(key)?.caller !== undefined;
      if (isPinnedLog) {
        return;
      }
      listener(key, notification);
    });
  }

  /**
   * Notes how many tools an instance last listed, for its status.
   *
   * @param key - The instance; an unknown one is ignored.
   * @param count - The size of the full `tools/list`.
   */
  recordToolCount(key: InstanceKey, count: number): void {
    const meta = this.meta.get(key);
    if (meta) {
      meta.toolCount = count;
    }
  }

  /**
   * Count a call against its instance and append it to the activity log.
   *
   * @param key - The instance; a call for one that has been removed is dropped.
   * @param entry - The call; its `at` becomes the instance's last-called time.
   */
  recordActivity(key: InstanceKey, entry: ActivityRecord): void {
    // A call that finishes after its server was removed must not bring the log
    // back. One that finishes after a Clear is new activity and is kept.
    const meta = this.meta.get(key);
    if (!meta) {
      return;
    }
    meta.callCount += 1;
    meta.lastCalledAt = entry.at;
    this.activity.record(key, entry);
  }

  /**
   * Reads the recorded activity for an instance.
   *
   * @param key - The instance.
   * @returns The entries, newest first; empty for an unknown instance.
   */
  getActivity(key: InstanceKey): ActivityEntry[] {
    return this.activity.newestFirst(key);
  }

  /**
   * Empties an instance's activity log; its call count is kept.
   *
   * @param key - The instance.
   */
  clearActivity(key: InstanceKey): void {
    this.activity.clear(key);
  }

  /**
   * Lists the enabled base servers, for the global aggregate endpoint.
   *
   * @returns Each one's name and the key of its instance (its id), sorted by name.
   */
  enabledServers(): ScopedServer[] {
    return [...this.meta]
      .filter(([key, meta]) => isBaseServerKey(key) && meta.config.enabled)
      .map(([key, meta]) => ({ name: meta.config.name, key }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Close every downstream client / kill every child process. The manager stays usable. */
  async stopAll(): Promise<void> {
    await this.endSessions(this.handles.clear());
    await this.pool.shutdown();
  }
}
