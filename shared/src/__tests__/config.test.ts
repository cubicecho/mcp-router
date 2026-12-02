import { describe, expect, it } from 'vitest';
import {
  DEFAULT_REGISTRY,
  instanceIdSchema,
  registrySchema,
  serverNameSchema,
  settingsFileSchema,
  slugify,
  suggestServerName,
} from '../config.ts';
import { ROUTER_DEFAULTS } from '../defaults.ts';

describe('suggestServerName', () => {
  it('uses the last path segment, lower-cased and made URL-safe', () => {
    expect(suggestServerName('io.github.Owner/My Repo')).toBe('my-repo');
    expect(suggestServerName('@scope/server-everything')).toBe('server-everything');
  });

  it('keeps a trailing dash, which slugify removes', () => {
    expect(suggestServerName('owner/--Weird  Name--')).toBe('weird-name--');
    expect(slugify('--Weird  Name--')).toBe('weird-name');
  });

  it('is empty when no usable character is left', () => {
    expect(suggestServerName('///')).toBe('');
  });
});

describe('the settings contract', () => {
  it('parses an empty settings object to the router defaults', () => {
    expect(settingsFileSchema.parse({})).toMatchObject(ROUTER_DEFAULTS);
  });
});

describe('the seeded registry', () => {
  it('is a registry the schema accepts as it is', () => {
    expect(registrySchema.parse(DEFAULT_REGISTRY)).toEqual(DEFAULT_REGISTRY);
  });
});

describe('ids', () => {
  // A workspace member's instance is keyed `w:<slug>:<server>`, which no server name may then equal.
  it.each([
    ['a server name or slug', serverNameSchema],
    ['an instance id', instanceIdSchema],
  ])('refuses ":" in %s', (_what, schema) => {
    expect(schema.safeParse('w:docs').success).toBe(false);
    expect(schema.safeParse('docs').success).toBe(true);
  });
});
