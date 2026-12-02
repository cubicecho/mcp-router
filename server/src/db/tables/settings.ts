import { timestamps } from '@cubicecho/server-kit/columns';
import { ROUTER_DEFAULTS } from '@mcp-router/shared';
import { sql } from 'drizzle-orm';
import { boolean, check, integer, jsonb, pgTable, text } from 'drizzle-orm/pg-core';

/** The id of the one settings row. */
export const SETTINGS_ROW_ID = 1;

/**
 * The router's settings: one row, whose columns are the keys `settingsFileSchema` describes.
 * The env vars PORT and HOST win over their columns at run time.
 */
export const settings = pgTable(
  'settings',
  {
    /** Always {@link SETTINGS_ROW_ID}; the check keeps it to one row. */
    id: integer('id').primaryKey().default(SETTINGS_ROW_ID),
    port: integer('port').notNull().default(ROUTER_DEFAULTS.port),
    /** A router's token from before 4.0. Boot imports it as an API key and clears it, so it is null after. */
    authToken: text('auth_token'),
    /** No longer turns auth off; boot only warns when it is false. */
    authEnabled: boolean('auth_enabled').notNull().default(true),
    /** Interface to bind. Null binds all interfaces. */
    host: text('host'),
    /** Extra browser Origins allowed to reach /mcp. */
    allowedOrigins: jsonb('allowed_origins').$type<string[]>().notNull().default([]),
    idleTimeoutMs: integer('idle_timeout_ms').notNull().default(ROUTER_DEFAULTS.idleTimeoutMs),
    sessionIdleTimeoutMs: integer('session_idle_timeout_ms').notNull().default(ROUTER_DEFAULTS.sessionIdleTimeoutMs),
    maxSessions: integer('max_sessions').notNull().default(ROUTER_DEFAULTS.maxSessions),
    connectTimeoutMs: integer('connect_timeout_ms').notNull().default(ROUTER_DEFAULTS.connectTimeoutMs),
    callTimeoutMs: integer('call_timeout_ms').notNull().default(ROUTER_DEFAULTS.callTimeoutMs),
    /** The router's network name. Null until first run writes one from the hostname. */
    instanceId: text('instance_id'),
    /** Whether /mcp takes clients without a key, at a private address. */
    openMcp: boolean('open_mcp').notNull().default(false),
    lanAdvertise: boolean('lan_advertise').notNull().default(false),
    lanDiscovery: boolean('lan_discovery').notNull().default(true),
    /** Discovery keys of network servers the operator chose not to add. */
    lanDismissed: jsonb('lan_dismissed').$type<string[]>().notNull().default([]),
    ...timestamps(),
  },
  (table) => [check('ck_settings_single_row', sql`${table.id} = ${sql.raw(String(SETTINGS_ROW_ID))}`)],
);

/** The settings row as read. */
export type SettingsRow = typeof settings.$inferSelect;
