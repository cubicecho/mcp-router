import { ErrorCode } from '@mcp-router/shared';
import { describe, expect, it } from 'vitest';
import { constraintError } from '../database-errors.ts';

// The other suites run on PGlite, which names the field `constraint`; the router runs on postgres-js.
describe('constraintError', () => {
  it.each(['constraint', 'constraint_name'])('reads the constraint from the driver field %s', (field) => {
    const driverError = Object.assign(new Error('duplicate key'), { code: '23505', [field]: 'uq_servers_name' });
    const error = constraintError(new Error('Failed query', { cause: driverError }));
    expect(error?.extensions.code).toBe(ErrorCode.Conflict);
  });

  it('leaves an error that is no constraint alone', () => {
    expect(constraintError(new Error('boom'))).toBeUndefined();
  });
});
