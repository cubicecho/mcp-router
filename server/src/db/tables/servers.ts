import { id, timestamps } from '@cubicecho/server-kit/columns';
import {
  CALLER_FORWARDING_DEFAULTS,
  type DiscoveredFrom,
  type EnvVarMeta,
  ISOLATION_SHARED,
  type Isolation,
  type ServerOAuth,
  type ServerSource,
  type ServerTransport,
} from '@mcp-router/shared';
import { boolean, integer, jsonb, pgTable, text, uniqueIndex } from 'drizzle-orm/pg-core';

/** One installed (or added) MCP server. The columns are `serverConfigSchema`'s keys. */
export const servers = pgTable(
  'servers',
  {
    id: id(),
    /** The route segment (/mcp/<name>) and install dir name; `serverNameSchema` rules. */
    name: text('name').notNull(),
    displayName: text('display_name'),
    description: text('description'),
    enabled: boolean('enabled').notNull().default(true),
    /** Where it came from: npm, pypi or remote. */
    source: jsonb('source').$type<ServerSource>().notNull(),
    /** How the router reaches it: a stdio command or a streamable-HTTP URL with headers. */
    transport: jsonb('transport').$type<ServerTransport>().notNull(),
    /** Env vars for a stdio child. Plaintext. */
    env: jsonb('env').$type<Record<string, string>>().notNull().default({}),
    /** What is known about each env var, for the UI to show. */
    envMeta: jsonb('env_meta').$type<Record<string, EnvVarMeta>>().notNull().default({}),
    /** Overrides the settings' idle shutdown, in ms. */
    idleTimeoutMs: integer('idle_timeout_ms'),
    /** Overrides the settings' tools/call timeout, in ms. */
    callTimeoutMs: integer('call_timeout_ms'),
    /** How callers share the downstream instance: `shared`, or an instance per session handle. */
    isolation: text('isolation').$type<Isolation>().notNull().default(ISOLATION_SHARED),
    /** Whether the server is told who made each proxied request. */
    forwardCaller: boolean('forward_caller').notNull().default(CALLER_FORWARDING_DEFAULTS.forwardCaller),
    /** The client request headers sent with the caller, by lower-case name. */
    forwardHeaders: jsonb('forward_headers')
      .$type<string[]>()
      .notNull()
      .default([...CALLER_FORWARDING_DEFAULTS.forwardHeaders]),
    /** A remote's OAuth sign-in, tokens included. Never sent to the UI. */
    oauth: jsonb('oauth').$type<ServerOAuth>(),
    /** Set when it was added from a server found on the local network. */
    discovered: jsonb('discovered').$type<DiscoveredFrom>(),
    ...timestamps(),
  },
  (table) => [uniqueIndex('uq_servers_name').on(table.name)],
);

/** A server row as read. */
export type ServerRow = typeof servers.$inferSelect;
