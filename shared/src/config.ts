import { z } from 'zod';
import { CALLER_FORWARDING_DEFAULTS, NAME_DEFAULTS, ROUTER_DEFAULTS } from './defaults.ts';
import { keyValueHintShape } from './registry.ts';

// Schemas for the router's stored config: every settings, registry, server and workspace row is validated against
// them when read, and so is every write. They also describe what the first-boot import reads from the JSON files an
// older router kept under DATA_DIR/config. Parsing stays lenient on unknown keys, so a value with extra keys still
// parses; the tables keep only the keys they have columns for.

/** A server name doubles as its route segment (/mcp/<name>) and its install dir. */
export const serverNameSchema = z
  .string()
  .min(1)
  .max(NAME_DEFAULTS.idNameMaxChars)
  .regex(/^[a-z0-9][a-z0-9._-]*$/, 'lowercase alphanumerics, dots, dashes, underscores; must start alphanumeric');

/** One registry the router can browse and install from. */
export const registrySchema = z
  .object({
    /** Unique short name, e.g. "official" */
    name: serverNameSchema,
    /** Base URL of an MCP-registry-API-compatible service, e.g. https://registry.modelcontextprotocol.io */
    url: z.url(),
  })
  .loose();

/** The registry list as one object: the import's `registries.json`. */
export const registriesFileSchema = z
  .object({
    registries: z.array(registrySchema).default([]),
  })
  .loose();

/** A configured registry. */
export type Registry = z.infer<typeof registrySchema>;
/** A parsed registry list. */
export type RegistriesFile = z.infer<typeof registriesFileSchema>;

/** The registry seeded on first run. */
export const DEFAULT_REGISTRY: Registry = {
  name: 'official',
  url: 'https://registry.modelcontextprotocol.io',
};

/** A router's network name: lowercase letters, digits and dashes. */
export const instanceIdSchema = z
  .string()
  .min(1)
  .max(NAME_DEFAULTS.idNameMaxChars)
  .regex(/^[a-z0-9][a-z0-9-]*$/, 'lowercase alphanumerics and dashes; must start alphanumeric');

/**
 * The router's settings: the one settings row, or an imported `settings.json`. Every key has a fallback, so an empty
 * object parses.
 */
export const settingsFileSchema = z
  .object({
    /** HTTP port. Env PORT wins over this. */
    port: z.number().int().positive().default(ROUTER_DEFAULTS.port),
    /** The token a router before 4.0 took. Boot imports it as an API key and clears it; nothing else reads it. */
    authToken: z.string().nullable().default(null),
    /** Once turned auth off; now only read at boot, to warn that it no longer does. */
    authEnabled: z.boolean().default(true),
    /** Network interface to bind. Env HOST wins. Unset binds all interfaces (needed for Docker/LAN
     *  exposure); set to 127.0.0.1 to restrict to localhost. */
    host: z.string().optional(),
    /** Extra browser Origins allowed to reach /mcp, for DNS-rebinding protection. Loopback origins
     *  are always allowed and native MCP clients send no Origin; add browser-based clients here. */
    allowedOrigins: z.array(z.string()).default([]),
    /** Default idle shutdown for stdio child processes (per-server override wins). */
    idleTimeoutMs: z.number().int().positive().default(ROUTER_DEFAULTS.idleTimeoutMs),
    /** How long an MCP session abandoned without a DELETE lives, from its last request or from when its GET stream
     *  closed. A session holding that stream open is never reclaimed: a reclaimed one answers 404, which the MCP SDK's
     *  client does not recover from. */
    sessionIdleTimeoutMs: z.number().int().positive().default(ROUTER_DEFAULTS.sessionIdleTimeoutMs),
    /** Cap on live 2025 MCP sessions per endpoint; a new session past it is refused 503, and none is evicted. */
    maxSessions: z.number().int().positive().default(ROUTER_DEFAULTS.maxSessions),
    /** How long a downstream connect (spawn plus the MCP initialize handshake) may take before the server is reported
     *  failed, which catches a child that starts and never speaks. Generous, since a first `uvx`/`npx` run may download
     *  the package first. A change applies at the next connect, not to a running child. */
    connectTimeoutMs: z.number().int().positive().default(ROUTER_DEFAULTS.connectTimeoutMs),
    /** How long one proxied `tools/call` may run before the router gives up on it (per-server override wins), in place
     *  of the MCP SDK's 60 s. Long, since the client's own timeout and its cancellation reach the downstream anyway.
     *  Read at call time. */
    callTimeoutMs: z.number().int().positive().default(ROUTER_DEFAULTS.callTimeoutMs),
    /** This router's name on the network, in its mDNS instance names. Written on first run from the
     *  hostname and then kept, so renaming the machine does not change the router's identity. */
    instanceId: instanceIdSchema.optional(),
    /** Whether the proxied /mcp endpoints take MCP clients without a key. Only ever while the router's address is a
     *  private one: anyone who can reach the port then uses every server. */
    openMcp: z.boolean().default(false),
    /** Announce each of the router's MCP endpoints on the local network over mDNS (`_mcp._tcp`), so other tools find
     *  them without its address. */
    lanAdvertise: z.boolean().default(false),
    /** Watch the local network for MCP servers that advertise themselves, and offer to add each one. */
    lanDiscovery: z.boolean().default(true),
    /** Servers found on the network that the user chose not to add, by their discovery key. */
    lanDismissed: z.array(z.string()).default([]),
  })
  .loose();

/** Parsed settings, fallbacks filled in. */
export type SettingsFile = z.infer<typeof settingsFileSchema>;

/** Where a server came from. */
export const SourceType = {
  /** Installed from a configured registry. */
  Registry: 'registry',
  /** Installed directly from npm. */
  Npm: 'npm',
  /** A PyPI package run with `uvx`. */
  Pypi: 'pypi',
  /** A server added by hand: nothing was installed. */
  Remote: 'remote',
} as const;
/** One of the {@link SourceType} values. */
export type SourceType = (typeof SourceType)[keyof typeof SourceType];

/** A child process the router spawns and talks to over stdin and stdout. */
export const TRANSPORT_STDIO = 'stdio' as const;
/** A server reached over streamable HTTP. */
export const TRANSPORT_STREAMABLE_HTTP = 'streamable-http' as const;

/** Every caller of an endpoint shares the server's one instance: what a stateless server wants. */
export const ISOLATION_SHARED = 'shared' as const;
/**
 * Each session handle a caller opens gets an instance of its own: what a server that keeps state between calls (an
 * open browser, a transaction) wants, so that two agents never drive the same one.
 */
export const ISOLATION_HANDLE = 'handle' as const;
/** How the callers of a server's endpoints share its downstream instance. */
export const isolationSchema = z.enum([ISOLATION_SHARED, ISOLATION_HANDLE]);
/** One of {@link ISOLATION_SHARED} or {@link ISOLATION_HANDLE}. */
export type Isolation = z.infer<typeof isolationSchema>;

/** Request headers that carry a caller's credentials to the router. No server is ever sent one. */
export const CREDENTIAL_HEADERS: ReadonlySet<string> = new Set([
  'authorization',
  'x-api-key',
  'cookie',
  'proxy-authorization',
]);

/** The client request headers a server is sent with its caller, by name in any case; kept in lower case. */
export const forwardHeadersSchema = z.array(
  z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9!#$%&'*+.^_`|~-]+$/, { error: ({ input }) => `"${input}" is not a header name` })
    .refine((name) => !CREDENTIAL_HEADERS.has(name), {
      error: ({ input }) => `"${input}" carries credentials and is never forwarded`,
    }),
);

/** Names to string values: env vars, headers, prompt arguments. */
export const stringMapSchema = z.record(z.string(), z.string());

/** A package installed from a package index, at a version or the latest. */
const packageShape = { package: z.string(), version: z.string().optional() };

/** Where a server came from, discriminated on `type`. */
export const serverSourceSchema = z.discriminatedUnion('type', [
  /** Installed from a configured registry. */
  z.object({
    type: z.literal(SourceType.Registry),
    /** Name of a configured registry */
    registry: z.string(),
    /** Registry server name, e.g. "io.github.owner/repo" */
    serverName: z.string(),
    version: z.string().optional(),
  }),
  /** Installed directly from npm, no registry involved. */
  z.object({ type: z.literal(SourceType.Npm), ...packageShape }),
  /** A PyPI package run via `uvx`, no registry involved. */
  z.object({ type: z.literal(SourceType.Pypi), ...packageShape }),
  /** A remote streamable-http/sse server we merely proxy to. Nothing installed. */
  z.object({
    type: z.literal(SourceType.Remote),
  }),
]);

/** How the router reaches a server, discriminated on `type`: a spawned command or a URL. */
export const serverTransportSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal(TRANSPORT_STDIO),
    /** Executable, e.g. "node" or an absolute bin path. */
    command: z.string(),
    args: z.array(z.string()).default([]),
    cwd: z.string().optional(),
  }),
  z.object({
    type: z.literal(TRANSPORT_STREAMABLE_HTTP),
    url: z.url(),
    headers: stringMapSchema.default({}),
  }),
]);

/** UI metadata for one env var, sourced from the registry's environmentVariables. */
export const envVarMetaSchema = z
  .object({
    ...keyValueHintShape,
    choices: z.array(z.string()).optional(),
  })
  .loose();

/**
 * A remote server's OAuth sign-in, as the router keeps it.
 *
 * `clientId`/`clientSecret` are typed by hand, for a server whose login only knows clients it was
 * told about in advance. Everything else is written by the router: the client the server's login
 * registered (or the router's own metadata URL, for one that takes it as an id), the redirect URI
 * that client was set up with, and the tokens. Values are plaintext, like `env`.
 */
export const serverOAuthSchema = z
  .object({
    /** A pre-registered client id. Wins over a registered one. */
    clientId: z.string().min(1).optional(),
    /** The secret of `clientId`, for a server that issues confidential clients. */
    clientSecret: z.string().min(1).optional(),
    /** Scopes to ask for when the server does not say which it wants. */
    scope: z.string().min(1).optional(),
    /** The redirect URI the stored client and tokens were obtained with. */
    redirectUri: z.url().optional(),
    /** What the server's login answered a registration with (RFC 7591), or the metadata-URL id. */
    clientInformation: z.record(z.string(), z.unknown()).optional(),
    /** The token response: access token, refresh token, expiry in seconds. */
    tokens: z.record(z.string(), z.unknown()).optional(),
    /** When `tokens` was saved, ISO; with `tokens.expires_in` it dates the access token. */
    tokensSavedAt: z.string().optional(),
  })
  .loose();

/** A remote server's stored OAuth sign-in. */
export type ServerOAuth = z.infer<typeof serverOAuthSchema>;

/** Which server on the local network a config was added from, so the router can recognise it again. */
export const discoveredFromSchema = z
  .object({
    /** The discovery key: the mDNS instance name the server is announced under. */
    key: z.string().min(1),
    /** The name the server gave itself (`serverInfo.name`), when it said. */
    name: z.string().min(1).optional(),
    /**
     * Set on a link saved when discovery read Server Cards. One host could serve several cards, so its key, cut to
     * the instance alone, may name another endpoint than the one saved: such a link is matched by its URL only, and
     * never moved. Adding the server from the network again saves a link without it.
     */
    legacyCard: z.literal(true).optional(),
  })
  .loose();

/** Where a discovered server came from. */
export type DiscoveredFrom = z.infer<typeof discoveredFromSchema>;

/** One installed server: a `servers` row, or an imported `servers/<name>.json`. */
export const serverConfigSchema = z
  .object({
    name: serverNameSchema,
    displayName: z.string().optional(),
    description: z.string().optional(),
    enabled: z.boolean().default(true),
    source: serverSourceSchema,
    transport: serverTransportSchema,
    /** Env vars passed to a stdio server's child process, stored as plaintext. A remote server's headers are on its
     *  transport instead. */
    env: stringMapSchema.default({}),
    /** Describes known env vars for UI rendering; keys are env var names. */
    envMeta: z.record(z.string(), envVarMetaSchema).default({}),
    /** Override the global stdio idle shutdown. */
    idleTimeoutMs: z.number().int().positive().optional(),
    /** Override the global proxied `tools/call` timeout. */
    callTimeoutMs: z.number().int().positive().optional(),
    /** How callers share the downstream instance; a workspace's instance follows its server's. */
    isolation: isolationSchema.default(ISOLATION_SHARED),
    /** Tell the server who made each proxied request, in its `_meta`. */
    forwardCaller: z.boolean().default(CALLER_FORWARDING_DEFAULTS.forwardCaller),
    /** The client request headers sent with the caller. Empty sends none. */
    forwardHeaders: forwardHeadersSchema.default(() => [...CALLER_FORWARDING_DEFAULTS.forwardHeaders]),
    /** OAuth sign-in for a remote server that asks for one; see {@link serverOAuthSchema}. */
    oauth: serverOAuthSchema.optional(),
    /** Set when the server was added from one found on the local network; see {@link discoveredFromSchema}. */
    discovered: discoveredFromSchema.optional(),
  })
  .loose();

/** Where a server came from. */
export type ServerSource = z.infer<typeof serverSourceSchema>;
/** How the router reaches a server. */
export type ServerTransport = z.infer<typeof serverTransportSchema>;
/** UI metadata for one env var. */
export type EnvVarMeta = z.infer<typeof envVarMetaSchema>;
/** One installed server's stored config. */
export type ServerConfig = z.infer<typeof serverConfigSchema>;

/** An installed server as the router holds it: its config, and the id of its row, which the router keys it by. */
export const storedServerSchema = serverConfigSchema.extend({ id: z.uuid() });
/** An installed server with its id. */
export type StoredServer = z.infer<typeof storedServerSchema>;

/**
 * A server's place in a workspace, with optional overrides. Every member runs as an instance of its own under the
 * workspace, apart from the server's global one, overrides or not. `env` and `headers` merge over the server's
 * (the workspace's keys win); the rest replace the server's when set.
 */
export const workspaceMemberSchema = z
  .object({
    /** Include this server in the workspace aggregate. Absent members are not in the workspace. */
    enabled: z.boolean().default(true),
    /** Env vars merged over the base server's env (stdio children). */
    env: stringMapSchema.optional(),
    /** Replaces the base server's stdio args entirely when set. */
    args: z.array(z.string()).optional(),
    /** Headers merged over the base server's headers (remote streamable-http). */
    headers: stringMapSchema.optional(),
    /** Replaces the base server's streamable-http URL entirely when set (remote members) —
     *  e.g. to scope a shared upstream to a workspace-specific path. */
    url: z.url().optional(),
    /** Whether the server is told who calls it through this workspace. Absent follows the server. */
    forwardCaller: z.boolean().optional(),
    /** Replaces the client request headers sent with the caller; empty sends none. Absent follows the server. */
    forwardHeaders: forwardHeadersSchema.optional(),
  })
  .loose();

/** The fields of a workspace, whichever way its members are keyed. */
const workspaceShape = {
  /** Human-facing display name. */
  name: z.string().min(1).max(NAME_DEFAULTS.workspaceNameMaxChars),
  /** URL slug — the route segment at /mcp/w/<slug>. */
  slug: serverNameSchema,
  /** Disable to 404 the workspace's endpoint without deleting it. */
  enabled: z.boolean().default(true),
  description: z.string().optional(),
};

/** A named custom aggregate exposing a chosen subset of servers at /mcp/w/<slug>. */
export const workspaceConfigSchema = z
  .object({
    ...workspaceShape,
    /** Members keyed by their server's id. Only listed servers are in the workspace. */
    members: z.record(z.uuid(), workspaceMemberSchema).default({}),
  })
  .loose();

/** A workspace as the router holds it: its config, and the id of its row, which the router keys it by. */
export const storedWorkspaceSchema = workspaceConfigSchema.extend({ id: z.uuid() });

/**
 * A workspace as an older router kept it, in `workspaces/<slug>.json`: its members keyed by server name. Read once, by
 * the first-boot import, which looks each name up.
 */
export const workspaceFileSchema = z
  .object({
    ...workspaceShape,
    /** Members keyed by base server name. */
    members: z.record(z.string(), workspaceMemberSchema).default({}),
  })
  .loose();

/** A server's participation in a workspace, with its overrides. */
export type WorkspaceMember = z.infer<typeof workspaceMemberSchema>;
/** One workspace's stored config. */
export type WorkspaceConfig = z.infer<typeof workspaceConfigSchema>;
/** A workspace with its id. */
export type StoredWorkspace = z.infer<typeof storedWorkspaceSchema>;
/** A workspace as an older router's file kept it. */
export type WorkspaceFile = z.infer<typeof workspaceFileSchema>;

/**
 * Cuts text down to the characters a server name may hold.
 *
 * @param text - Any text.
 * @returns Lower-cased text with each run of other characters turned into one dash and leading non-alphanumerics
 * dropped; may be empty, and is not length-limited.
 */
function toNameChars(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '');
}

/**
 * Derives a URL slug from a display name.
 *
 * @param name - The display name.
 * @returns A value `serverNameSchema` accepts, or an empty string when the name has no usable characters.
 */
export function slugify(name: string): string {
  return toNameChars(name)
    .replace(/[-.]+$/, '') // no trailing dash/dot
    .slice(0, NAME_DEFAULTS.idNameMaxChars);
}

/**
 * Suggests a local server name from a package or registry name.
 *
 * @param raw - A name like "io.github.owner/repo"; only the part after the last slash is used.
 * @returns The suggestion, cut to the longest allowed name. Empty when nothing usable is left, so validate it before
 * saving.
 */
export function suggestServerName(raw: string): string {
  const lastSegment = raw.split('/').pop() ?? raw;
  return toNameChars(lastSegment).slice(0, NAME_DEFAULTS.idNameMaxChars);
}
