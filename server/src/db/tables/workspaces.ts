import { id, timestamps } from '@cubicecho/server-kit/columns';
import { boolean, pgTable, text, uniqueIndex } from 'drizzle-orm/pg-core';

/** A custom aggregate exposing a chosen subset of servers at /mcp/w/<slug>. */
export const workspaces = pgTable(
  'workspaces',
  {
    id: id(),
    /** Display name. */
    name: text('name').notNull(),
    /** The route segment at /mcp/w/<slug>; `serverNameSchema` rules. */
    slug: text('slug').notNull(),
    /** Off 404s the endpoint without deleting the workspace. */
    enabled: boolean('enabled').notNull().default(true),
    description: text('description'),
    ...timestamps(),
  },
  (table) => [uniqueIndex('uq_workspaces_slug').on(table.slug)],
);

/** A workspace row as read. */
export type WorkspaceRow = typeof workspaces.$inferSelect;
