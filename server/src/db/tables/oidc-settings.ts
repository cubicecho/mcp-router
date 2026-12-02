import { moment } from '@cubicecho/server-kit/columns';
import { sql } from 'drizzle-orm';
import { check, pgTable, text } from 'drizzle-orm/pg-core';

/**
 * The one OIDC pairing of a router before 4.0. Boot moves it to `sso_providers` (sso/migrate.ts) and a later release drops
 * the table. It holds credentials, so it is not in the GraphQL schema.
 */
export const oidcSettings = pgTable(
  'oidc_settings',
  {
    id: text('id').primaryKey().default('oidc'),
    issuer: text('issuer').notNull(),
    clientId: text('client_id').notNull(),
    clientSecret: text('client_secret'),
    // How the secret is sent to the token endpoint.
    clientAuth: text('client_auth').notNull().default('client_secret_basic'),
    // What the login page's button calls the provider.
    name: text('name').notNull(),
    // RFC 7592: what deletes the registration at the provider when this router disconnects.
    registrationAccessToken: text('registration_access_token'),
    registrationClientUri: text('registration_client_uri'),
    updatedAt: moment('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [check('ck_oidc_settings_singleton', sql`${table.id} = 'oidc'`)],
);

/** The pairing row as read. */
export type OidcSettings = typeof oidcSettings.$inferSelect;
