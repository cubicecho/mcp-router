import { settingsFileSchema } from '@mcp-router/shared';
import { describe, expect, it } from 'vitest';
import { EDITABLE_SETTINGS } from '../write-hooks.ts';

describe('EDITABLE_SETTINGS', () => {
  it('names only settings the schema has, so a renamed one cannot be left open', () => {
    const known = Object.keys(settingsFileSchema.shape);
    expect([...EDITABLE_SETTINGS].filter((key) => known.includes(key) === false)).toEqual([]);
  });
});
