import { ErrorCode, settingsFileSchema } from '@mcp-router/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb, resetTestDb } from '../../db/__tests__/test-db.ts';
import type { Database } from '../../db/client.ts';
import { EDITABLE_SETTINGS, writtenRows } from '../write-hooks.ts';
import { createHarness, type Harness } from './harness.ts';

const OPEN_MCP = `mutation { updateSetting(where: { id: { eq: 1 } }, set: { openMcp: true }) { openMcp } }`;

describe('EDITABLE_SETTINGS', () => {
  it('names only settings the schema has, so a renamed one cannot be left open', () => {
    const known = Object.keys(settingsFileSchema.shape);
    expect([...EDITABLE_SETTINGS].filter((key) => known.includes(key) === false)).toEqual([]);
  });
});

describe('writtenRows', () => {
  it.each([
    { case: 'one created row', args: { values: { name: 'a' } }, expected: [{ name: 'a' }] },
    {
      case: 'several created rows',
      args: { values: [{ name: 'a' }, { name: 'b' }] },
      expected: [{ name: 'a' }, { name: 'b' }],
    },
    {
      case: 'a batch update, skipping statements with no set',
      args: { updates: [{ set: { name: 'a' } }, {}] },
      expected: [{ name: 'a' }],
    },
    { case: 'a single update', args: { set: { name: 'a' } }, expected: [{ name: 'a' }] },
    { case: 'a write with no rows', args: {}, expected: [] },
  ])('collects $case', ({ args, expected }) => {
    const rows = writtenRows(args);

    expect(rows).toEqual(expected);
  });
});

describe('opening /mcp without a key', () => {
  let database: Database;
  let harness: Harness;

  beforeAll(async () => {
    database = await createTestDb();
  });

  afterAll(() => database.close());

  beforeEach(async () => {
    await resetTestDb(database);
    harness = await createHarness(database);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await harness.close();
  });

  it('is refused at a public address', async () => {
    vi.stubEnv('PUBLIC_URL', 'https://mcp.example.com');

    const { code, message } = await harness.expectError(OPEN_MCP);

    expect(code).toBe(ErrorCode.BadUserInput);
    expect(message).toContain('https://mcp.example.com');
  });

  it('leaves the setting off when refused at a public address', async () => {
    vi.stubEnv('PUBLIC_URL', 'https://mcp.example.com');

    await harness.expectError(OPEN_MCP);

    expect(harness.store.getSettings().openMcp).toBe(false);
  });

  it('is accepted at a private address', async () => {
    vi.stubEnv('PUBLIC_URL', 'http://192.168.1.10:3000');

    const data = await harness.expectOk(OPEN_MCP);

    expect(data.updateSetting).toEqual({ openMcp: true });
  });
});
