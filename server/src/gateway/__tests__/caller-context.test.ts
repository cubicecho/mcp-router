import { describe, expect, it } from 'vitest';
import { ANONYMOUS_OWNER } from '../../core/request-caller.ts';
import { CALLER_META_KEY, callerForwarder, EndpointKind } from '../caller-context.ts';

describe('callerForwarder', () => {
  it('leaves out an allow-listed name the request does not carry, even one every object inherits', () => {
    const forward = callerForwarder(() => ({ endpoint: EndpointKind.Aggregate, headers: ['constructor'] }), undefined);

    const { _meta } = forward.params('notes', { _meta: {} as Record<string, unknown> });

    expect(_meta[CALLER_META_KEY]).toEqual({ owner: ANONYMOUS_OWNER, endpoint: EndpointKind.Aggregate, headers: {} });
  });
});
