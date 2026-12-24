// The values the config contract falls back to or is bounded by, as plain data.
// Nothing here computes, reads the environment or imports.

/** What a router setting means when it is absent (from the settings row, or from an imported settings.json). */
export interface RouterSettings {
  /** The port to listen on. `PORT` overrides it. */
  port: number;
  /** How long an unused stdio child runs before it is stopped, in ms. A server's own `idleTimeoutMs` overrides it. */
  idleTimeoutMs: number;
  /** How long an MCP session may go unused before the router reclaims it, in ms. */
  sessionIdleTimeoutMs: number;
  /** Live 2025 MCP sessions per endpoint. A new session past it is refused, and none is evicted. */
  maxSessions: number;
  /** How long a spawn plus the MCP handshake may take, in ms. Long, because a first `uvx` or `npx` run downloads the package. */
  connectTimeoutMs: number;
  /** How long one proxied `tools/call` may take, in ms. A server's own `callTimeoutMs` overrides it. */
  callTimeoutMs: number;
}

/** The values the router's settings fall back to, frozen. */
export const ROUTER_DEFAULTS: Readonly<RouterSettings> = Object.freeze({
  port: 3000,
  idleTimeoutMs: 300_000,
  sessionIdleTimeoutMs: 1_800_000,
  maxSessions: 1_000,
  connectTimeoutMs: 60_000,
  callTimeoutMs: 600_000,
});

/** The session handles a server with `isolation: 'handle'` hands out. */
export interface IsolationSettings {
  /** How long a handle lives without a call before its instance is closed and the handle forgotten, in ms. */
  handleIdleTimeoutMs: number;
  /** Handles open at once per instance (a server's own, or a workspace member's); `open_session` is refused past it. */
  maxHandlesPerInstance: number;
}

/** The session-handle limits, frozen. */
export const ISOLATION_DEFAULTS: Readonly<IsolationSettings> = Object.freeze({
  handleIdleTimeoutMs: 1_800_000,
  maxHandlesPerInstance: 16,
});

/** What a server is told about who calls it through the router. */
export interface CallerForwardingSettings {
  /** Whether a server is told its caller at all. */
  forwardCaller: boolean;
  /** The client request headers passed on with the caller, by lower-case name. */
  forwardHeaders: readonly string[];
}

/** What a server is told about its callers until its settings say otherwise, frozen. */
export const CALLER_FORWARDING_DEFAULTS: Readonly<CallerForwardingSettings> = Object.freeze({
  forwardCaller: true,
  forwardHeaders: Object.freeze(['x-agent-id', 'x-run-id']),
});

/** How long the names in config files may be. */
export interface NameSettings {
  /**
   * Longest server name, registry name, workspace slug or instance id, in characters. Each is a route segment or a
   * file name.
   */
  idNameMaxChars: number;
  /** Longest workspace display name, in characters. */
  workspaceNameMaxChars: number;
}

/** The length limits on names in config files, frozen. */
export const NAME_DEFAULTS: Readonly<NameSettings> = Object.freeze({
  idNameMaxChars: 64,
  workspaceNameMaxChars: 100,
});

/** API keys for machine callers. The UI's form is held to the same limits as the server's api-key plugin. */
export interface ApiKeySettings {
  /** Longest name a key may have, in characters. */
  nameMaxChars: number;
  /** Longest lifetime a key may be given, in days. A key may also never expire. */
  maxExpiresInDays: number;
  /** Random characters in a new key, after its prefix. */
  lengthChars: number;
  /** How many characters of an imported token are kept in the clear, as the api-key plugin keeps of a minted key. */
  visibleChars: number;
}

/** The API key limits, frozen. */
export const API_KEY_DEFAULTS: Readonly<ApiKeySettings> = Object.freeze({
  nameMaxChars: 64,
  maxExpiresInDays: 365,
  lengthChars: 48,
  visibleChars: 6,
});
