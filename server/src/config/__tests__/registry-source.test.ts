import { serverConfigSchema } from '@mcp-router/shared';
import { describe, expect, it } from 'vitest';
import { convertRegistrySource } from '../registry-source.ts';
import { REGISTRY_SOURCE_CASES } from './registry-source-cases.ts';

const ENV = { API_KEY: 'kept-secret' };
const ENV_META = { API_KEY: { description: 'The key', isRequired: true, isSecret: true } };

describe('convertRegistrySource', () => {
  it.each(REGISTRY_SOURCE_CASES)('converts $what', ({ source, transport, expected }) => {
    const file = { name: 'echo', source, transport, env: ENV, envMeta: ENV_META };
    const converted = convertRegistrySource(file);
    expect(converted).toEqual({ ...file, source: expected });
    expect(serverConfigSchema.safeParse(converted).success).toBe(true);
  });

  it.each([null, 'text', {}, { source: 'registry' }])('leaves %j for validation to refuse', (value) => {
    expect(convertRegistrySource(value)).toBe(value);
  });
});
