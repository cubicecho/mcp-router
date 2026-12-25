import { describe, expect, it } from 'vitest';
import { forwardHeadersError, forwardHeadersFromLines } from '@/lib/forward-headers';

describe('the client headers typed into a form', () => {
  it('reads one lower-cased name per line', () => {
    expect(forwardHeadersFromLines('X-Agent-Id\n\n  x-run-id ')).toEqual(['x-agent-id', 'x-run-id']);
  });

  it('reads blank text as none', () => {
    expect(forwardHeadersError('')).toBeUndefined();
    expect(forwardHeadersFromLines('')).toEqual([]);
  });

  it('says why a name is refused', () => {
    expect(forwardHeadersError('x-ok\nCookie')).toBe('"cookie" carries credentials and is never forwarded');
    expect(forwardHeadersError('two words')).toBe('"two words" is not a header name');
  });
});
