import { ProtocolError, ProtocolErrorCode, SdkError, SdkErrorCode } from '@cubicecho/mcp-host';
import { describe, expect, it } from 'vitest';
import { toProtocolError } from '../track.ts';

describe('toProtocolError', () => {
  it('passes a downstream protocol error through as the same error', () => {
    const downstream = new ProtocolError(ProtocolErrorCode.InvalidParams, 'bad city', { field: 'city' });

    const crossed = toProtocolError(downstream);

    expect(crossed).toBe(downstream);
  });

  it('keeps a downstream protocol error’s code and data', () => {
    const crossed = toProtocolError(new ProtocolError(ProtocolErrorCode.InvalidParams, 'bad city', { field: 'city' }));

    expect(crossed).toMatchObject({ code: ProtocolErrorCode.InvalidParams, data: { field: 'city' } });
  });

  it.each([
    { sdkCode: SdkErrorCode.RequestTimeout, expected: -32001 },
    { sdkCode: SdkErrorCode.ConnectionClosed, expected: -32000 },
    { sdkCode: SdkErrorCode.SendFailed, expected: ProtocolErrorCode.InternalError },
    { sdkCode: SdkErrorCode.NotConnected, expected: ProtocolErrorCode.InternalError },
  ])('answers a client-side $sdkCode with code $expected', ({ sdkCode, expected }) => {
    const crossed = toProtocolError(new SdkError(sdkCode, 'downstream went quiet'));

    expect(crossed).toBeInstanceOf(ProtocolError);
    expect(crossed.code).toBe(expected);
    expect(crossed.message).toContain('downstream went quiet');
  });

  it('answers any other failure with an InternalError carrying its message', () => {
    const crossed = toProtocolError(new Error('spawn ENOENT'));

    expect(crossed.code).toBe(ProtocolErrorCode.InternalError);
    expect(crossed.message).toContain('spawn ENOENT');
  });
});
