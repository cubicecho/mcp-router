import { describe, expect, it } from 'vitest';
import { openDatabase } from '../client.ts';
import { settings } from '../tables/settings.ts';
import { openTestDatabase } from './test-db.ts';

describe('openDatabase', () => {
  it('names where it is without the password, and connects to nothing until the first query', async () => {
    const database = openDatabase('postgres://router:secret@postgres:5432/router', { isProduction: true });
    expect(database.location).toBe('postgres postgres/router');
    expect(database.location).not.toContain('secret');
    await database.close();
  });
});

describe('openTestDatabase', () => {
  it('migrates an in-memory PGlite that the tables can be written to', async () => {
    const database = openTestDatabase();
    await database.ensureSchema();
    await database.db.insert(settings).values({ instanceId: 'kept' });
    const [row] = await database.db.select().from(settings);
    expect(row?.instanceId).toBe('kept');
    await database.close();
  });
});
