import { cp, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REGISTRY_SOURCE_CASES } from '../../config/__tests__/registry-source-cases.ts';
import { type Database, MIGRATIONS_FOLDER } from '../client.ts';
import { servers } from '../tables/servers.ts';
import { openTestDatabase } from './test-db.ts';

const MIGRATION = 'convert_registry_sources';

/** Every column of a server but `source`, which is all the migration may change. */
const OTHER_COLUMNS = {
  display_name: 'Echo',
  description: 'Says it back.',
  enabled: false,
  env: { API_KEY: 'kept-secret' },
  env_meta: { API_KEY: { description: 'The key', isRequired: true, isSecret: true } },
};

describe('the convert_registry_sources migration', () => {
  let database: Database;
  let migrationsDir: string;

  /**
   * Copies committed migrations into the folder this database migrates from.
   *
   * @param shouldAdd - Whether to copy the migration in a folder of this name.
   */
  async function addMigrations(shouldAdd: (folder: string) => boolean): Promise<void> {
    const folders = (await readdir(MIGRATIONS_FOLDER)).filter(shouldAdd);
    await Promise.all(
      folders.map((folder) =>
        cp(path.join(MIGRATIONS_FOLDER, folder), path.join(migrationsDir, folder), { recursive: true }),
      ),
    );
  }

  beforeAll(async () => {
    migrationsDir = await mkdtemp(path.join(tmpdir(), 'mcp-router-migrations-'));
    const target = (await readdir(MIGRATIONS_FOLDER)).find((folder) => folder.endsWith(MIGRATION)) ?? '';
    // A folder's name starts with its timestamp, so names sort in the order they are applied.
    await addMigrations((folder) => folder < target);
    database = openTestDatabase(migrationsDir);
    await database.ensureSchema();
    for (const [index, { source, transport }] of REGISTRY_SOURCE_CASES.entries()) {
      const row = { name: `server-${index}`, ...OTHER_COLUMNS, source, transport };
      await database.db.execute(sql`
        INSERT INTO servers (name, display_name, description, enabled, env, env_meta, source, transport)
        SELECT name, display_name, description, enabled, env, env_meta, source, transport
        FROM jsonb_populate_record(NULL::servers, ${JSON.stringify(row)}::jsonb)`);
    }
    await addMigrations((folder) => folder >= target);
    await database.ensureSchema();
  });

  afterAll(async () => {
    await database.close();
    await rm(migrationsDir, { recursive: true, force: true });
  });

  it.each(REGISTRY_SOURCE_CASES.map((item, index) => ({ ...item, name: `server-${index}` })))(
    'converts $what, and nothing else about it',
    async ({ name, transport, expected }) => {
      const rows = await database.db.select().from(servers).where(eq(servers.name, name));
      expect(rows).toEqual([
        expect.objectContaining({
          displayName: OTHER_COLUMNS.display_name,
          description: OTHER_COLUMNS.description,
          enabled: OTHER_COLUMNS.enabled,
          env: OTHER_COLUMNS.env,
          envMeta: OTHER_COLUMNS.env_meta,
          transport,
          source: expected,
        }),
      ]);
    },
  );
});
