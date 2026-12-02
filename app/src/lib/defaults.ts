// Every value in the UI someone might tune, as plain data. Nothing here computes or imports.

/** How often the UI re-reads live data, and how long it trusts what it has. */
export interface PollingSettings {
  /** Router status in the sidebar and settings page, in ms. */
  statusMs: number;
  /** The server list: live call counts and last-called times, in ms. */
  serverListMs: number;
  /** One server's or workspace's detail page: state and pid, members and enabled, in ms. */
  detailMs: number;
  /** The activity log, while its tab is open, in ms. */
  activityMs: number;
  /** How long a capability listing is reused before it is fetched again, in ms. Fetching may spawn a server. */
  capabilityStaleMs: number;
  /** The servers found on the local network, in ms. */
  discoveryMs: number;
}

/** The polling intervals and stale times the query hooks use. */
export const POLLING_DEFAULTS: Readonly<PollingSettings> = Object.freeze({
  statusMs: 15_000,
  serverListMs: 5_000,
  detailMs: 10_000,
  activityMs: 5_000,
  capabilityStaleMs: 60_000,
  discoveryMs: 10_000,
});

/** How much the UI shows before it asks for a click. */
export interface DisplaySettings {
  /** Levels of a JSON value that start open. Deeper ones start folded. */
  jsonOpenDepth: number;
  /** The server list gets a filter box once it has more rows than this. */
  filterAboveServers: number;
  /** Fewest rows of a tool's arguments box. */
  argsMinRows: number;
  /** Most rows of a tool's arguments box before it scrolls. */
  argsMaxRows: number;
}

/** The display thresholds the components use. */
export const DISPLAY_DEFAULTS: Readonly<DisplaySettings> = Object.freeze({
  jsonOpenDepth: 3,
  filterAboveServers: 5,
  argsMinRows: 3,
  argsMaxRows: 10,
});

/**
 * How many rows each list asks the server for. The server pages every list (50 when none is named, 500 at most) and
 * refuses an operation that costs more than its limit, so a list read beside another (servers and their runtimes,
 * workspaces and their members) asks for fewer.
 */
export interface PageSettings {
  /** Installed servers, and the runtimes read beside them. */
  serversPerPage: number;
  /** Workspaces on the workspaces page. */
  workspacesPerPage: number;
  /** Workspace members, across every workspace on the workspaces page, or in one workspace. */
  workspaceMembersPerPage: number;
  /** Configured registries. */
  registriesPerPage: number;
  /** One registry search page. */
  registrySearchPerPage: number;
  /** Tools, resources or prompts of one server or workspace. */
  capabilitiesPerPage: number;
  /** Recorded calls of one server or workspace. */
  activityPerPage: number;
  /** Servers found on the local network. */
  lanServersPerPage: number;
}

/** The page sizes the API client asks for. */
export const PAGE_DEFAULTS: Readonly<PageSettings> = Object.freeze({
  serversPerPage: 200,
  workspacesPerPage: 100,
  workspaceMembersPerPage: 300,
  registriesPerPage: 100,
  registrySearchPerPage: 20,
  capabilitiesPerPage: 500,
  activityPerPage: 200,
  lanServersPerPage: 100,
});

/** The window a remote server's OAuth sign-in opens in. */
export interface OAuthPopupSettings {
  /** Its width, in px: about what a login page is laid out for. */
  widthPx: number;
  /** Its height, in px. */
  heightPx: number;
  /** How often to look whether the user closed it without finishing, in ms. */
  closedPollMs: number;
}

/** The OAuth sign-in window's size and how often it is checked. */
export const OAUTH_POPUP_DEFAULTS: Readonly<OAuthPopupSettings> = Object.freeze({
  widthPx: 520,
  heightPx: 720,
  closedPollMs: 1000,
});

/** What a new API key may be given. */
export interface ApiKeySettings {
  /** The lifetimes offered besides never expiring, in days. */
  expiryChoicesDays: readonly number[];
}

/** The choices the create-API-key dialog offers. */
export const API_KEY_DEFAULTS: Readonly<ApiKeySettings> = Object.freeze({
  // biome-ignore lint/style/noMagicNumbers: the values are the tunables this group names.
  expiryChoicesDays: Object.freeze([7, 30, 90, 365]),
});
