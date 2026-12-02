import { ErrorCode as KitErrorCode } from '@cubicecho/server-kit/graphql';
import { ErrorCode } from '@mcp-router/shared';
import { describe, expect, it } from 'vitest';

// The UI reads the codes from the shared package, which can't depend on server-kit, and the server throws the kit's.
describe('error codes', () => {
  it.each(Object.entries(KitErrorCode))('carries server-kit’s %s as the same value', (name, value) => {
    expect(ErrorCode).toHaveProperty(name, value);
  });
});
