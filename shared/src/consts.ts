// Facts several modules share: what could not be different and still be a correct program. Tunables are defaults.ts.

/** Milliseconds in a second. */
export const MS_PER_SECOND = 1000;
/** Milliseconds in a minute. */
export const MS_PER_MINUTE = 60_000;
/** Seconds in a minute. */
export const SECONDS_PER_MINUTE = 60;
/** Seconds in an hour. */
export const SECONDS_PER_HOUR = 3600;
/** Seconds in a day. */
export const SECONDS_PER_DAY = 86_400;
/** What people call the router: a login's consent page and an OIDC provider show it, and the boot log says it. */
export const ROUTER_TITLE = 'MCP Router';
/** What the router calls itself on the MCP wire: its server name to clients, and its client name to the servers. */
export const ROUTER_NAME = 'mcp-router';
