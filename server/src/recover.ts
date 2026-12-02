// `node server/src/recover.ts`, beside the running server (`docker exec <container> node server/src/recover.ts`): prints a
// link that signs the oldest admin in once. It makes no account. Whoever can run it can already read the database and the
// signing secret.
import { createSignInLink, signInLinkUrl } from '@cubicecho/server-kit/auth';
import { settingsFileSchema } from '@mcp-router/shared';
import { eq } from 'drizzle-orm';
import { firstAdmin } from './auth/admin.ts';
import { createAuth } from './auth/better-auth.ts';
import { databaseUrl, isProduction, routerUrl } from './config/env.ts';
import { settingsFromRow } from './config/rows.ts';
import { openDatabase } from './db/client.ts';
import { SETTINGS_ROW_ID, settings } from './db/tables/settings.ts';

const database = openDatabase(databaseUrl(), { isProduction: isProduction() });
try {
  const admin = await firstAdmin(database.db);
  if (admin === null) {
    console.error('[recover] nobody is an admin. Set the router up from its page instead.');
    process.exitCode = 1;
  } else {
    const [row] = await database.db.select().from(settings).where(eq(settings.id, SETTINGS_ROW_ID));
    const baseUrl = routerUrl(row === undefined ? settingsFileSchema.parse({}) : settingsFromRow(row));
    const auth = createAuth(database.db, { baseUrl });
    const { token, expiresAt } = await createSignInLink(auth, admin.id);
    console.log(
      `Sign in as ${admin.email}, once, before ${expiresAt.toISOString()}:\n\n${signInLinkUrl(baseUrl, token)}\n`,
    );
  }
} finally {
  await database.close();
}
