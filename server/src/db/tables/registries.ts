import { id, timestamps } from '@cubicecho/server-kit/columns';
import { pgTable, text, uniqueIndex } from 'drizzle-orm/pg-core';

/** A registry the router can browse and install from. */
export const registries = pgTable(
  'registries',
  {
    id: id(),
    /** Unique short name, e.g. "official". Install sources refer to a registry by it. */
    name: text('name').notNull(),
    /** Base URL of an MCP-registry-API-compatible service. */
    url: text('url').notNull(),
    ...timestamps(),
  },
  (table) => [uniqueIndex('uq_registries_name').on(table.name)],
);

/** A registry row as read. */
export type RegistryRow = typeof registries.$inferSelect;
