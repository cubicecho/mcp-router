import { describe, expect, it, vi } from 'vitest';
import { forwardElicitation, InFlightLedger } from '../in-flight.ts';
import type { UpstreamCaller, UpstreamServer } from '../upstream.ts';

/** What a 2025 session's client declared, in the shape the upstream server reports it. */
type ClientCapabilities = NonNullable<ReturnType<UpstreamServer['getClientCapabilities']>>;

/** A wait for a session's GET stream that a test resolves by hand. */
interface StreamWait {
  waitForStream: (timeoutMs: number) => Promise<boolean>;
  /** Says the client now holds the stream, or that the wait ran out. */
  settle: (held: boolean) => void;
}

/**
 * Builds a GET-stream wait the test controls.
 *
 * @param [held] - Whether the stream is held already.
 * @returns The wait.
 */
function streamWait(held = true): StreamWait {
  let settle: (value: boolean) => void = () => {};
  const pending = new Promise<boolean>((resolve) => {
    settle = resolve;
  });
  return { waitForStream: () => (held ? Promise.resolve(true) : pending), settle: (value) => settle(value) };
}

/**
 * Builds the caller of a request made on a 2025 session whose client declared the given capabilities.
 *
 * @param capabilities - What the session's client declared.
 * @param [elicitInput] - Stands in for the server's question to its client.
 * @param [stream] - The session's GET-stream wait; held already unless given.
 * @returns The caller.
 */
function caller(
  capabilities: ClientCapabilities,
  elicitInput: UpstreamServer['elicitInput'] = vi.fn(),
  stream: StreamWait = streamWait(),
): UpstreamCaller {
  const server = { getClientCapabilities: () => capabilities, elicitInput } as unknown as UpstreamServer;
  return { server, session: { id: 'session-1', waitForStream: stream.waitForStream }, notify: vi.fn() };
}

const QUESTION = {
  message: 'Who is asking?',
  requestedSchema: { type: 'object' as const, properties: { name: { type: 'string' as const } } },
};

/**
 * Builds a request that has not settled.
 *
 * @param [owner] - The upstream request it runs for.
 * @returns The running request.
 */
const running = (owner?: UpstreamCaller) => ({ caller: owner, settled: new AbortController().signal });

describe('InFlightLedger', () => {
  it('names the one request in flight on an instance, and nothing once it settles', async () => {
    const ledger = new InFlightLedger();
    const owner = caller({});
    let finish = () => {};
    const call = ledger.track('alpha', owner, () => new Promise<void>((resolve) => (finish = resolve)));

    expect(ledger.sole('alpha')?.caller).toBe(owner);
    expect(ledger.sole('beta')).toBeUndefined();

    const { settled } = ledger.sole('alpha') ?? { settled: undefined };
    finish();
    await call;
    expect(ledger.sole('alpha')).toBeUndefined();
    expect(settled?.aborted).toBe(true);
  });

  it('names nobody while two requests are in flight on one instance', async () => {
    const ledger = new InFlightLedger();
    const finishers: Array<() => void> = [];
    const hold = () => new Promise<void>((resolve) => finishers.push(resolve));
    const calls = [ledger.track('alpha', caller({}), hold), ledger.track('alpha', caller({}), hold)];

    expect(ledger.sole('alpha')).toBeUndefined();

    for (const finish of finishers) {
      finish();
    }
    await Promise.all(calls);
  });

  it('lets go of a request that rejects', async () => {
    const ledger = new InFlightLedger();
    await expect(ledger.track('alpha', undefined, () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(ledger.sole('alpha')).toBeUndefined();
  });
});

describe('forwardElicitation', () => {
  const signal = new AbortController().signal;

  it("asks the session's client and hands back its answer", async () => {
    const elicitInput = vi.fn(async () => ({ action: 'accept' as const, content: { name: 'tester' } }));
    const answer = await forwardElicitation(
      running(caller({ elicitation: { form: {} } }, elicitInput)),
      QUESTION,
      signal,
      1_000,
    );

    expect(answer).toEqual({ action: 'accept', content: { name: 'tester' } });
    expect(elicitInput).toHaveBeenCalledWith(QUESTION, expect.objectContaining({ timeout: 1_000 }));
  });

  it('declines when no one request can be named, or it was made for no request', async () => {
    expect(await forwardElicitation(undefined, QUESTION, signal, 1_000)).toEqual({ action: 'decline' });
    expect(await forwardElicitation(running(), QUESTION, signal, 1_000)).toEqual({ action: 'decline' });
  });

  it('declines a 2026-07-28 request, which has no session to ask through, without asking', async () => {
    const elicitInput = vi.fn();
    const { server, notify } = caller({ elicitation: { form: {} } }, elicitInput);

    expect(await forwardElicitation(running({ server, notify }), QUESTION, signal, 1_000)).toEqual({
      action: 'decline',
    });
    expect(elicitInput).not.toHaveBeenCalled();
  });

  it('declines for a client that did not declare the mode asked for, without asking it', async () => {
    const elicitInput = vi.fn();
    const formOnly = running(caller({ elicitation: { form: {} } }, elicitInput));
    const none = running(caller({}, elicitInput));
    const link = { mode: 'url' as const, message: 'Sign in', url: 'https://example.com', elicitationId: '1' };

    expect(await forwardElicitation(formOnly, link, signal, 1_000)).toEqual({ action: 'decline' });
    expect(await forwardElicitation(none, QUESTION, signal, 1_000)).toEqual({ action: 'decline' });
    expect(elicitInput).not.toHaveBeenCalled();
  });

  it('cancels once the call that asked has settled, rather than leaving the question open', async () => {
    const settled = new AbortController();
    const elicitInput = vi.fn(
      (_params: unknown, options?: { signal?: AbortSignal }) =>
        new Promise<never>((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const request = { caller: caller({ elicitation: { form: {} } }, elicitInput), settled: settled.signal };

    const answer = forwardElicitation(request, QUESTION, signal, 1_000);
    settled.abort();

    expect(await answer).toEqual({ action: 'cancel' });
  });

  it('holds a question back until the session holds its GET stream, then asks', async () => {
    const elicitInput = vi.fn(async () => ({ action: 'accept' as const, content: { name: 'tester' } }));
    const stream = streamWait(false);

    const answer = forwardElicitation(
      running(caller({ elicitation: { form: {} } }, elicitInput, stream)),
      QUESTION,
      signal,
      1_000,
    );
    await new Promise((resolve) => setImmediate(resolve));
    expect(elicitInput).not.toHaveBeenCalled();

    stream.settle(true);
    expect(await answer).toEqual({ action: 'accept', content: { name: 'tester' } });
  });

  it('cancels a question still waiting for its stream once the call that asked has settled', async () => {
    const elicitInput = vi.fn();
    const settled = new AbortController();
    const request = {
      caller: caller({ elicitation: { form: {} } }, elicitInput, streamWait(false)),
      settled: settled.signal,
    };

    const answer = forwardElicitation(request, QUESTION, signal, 1_000);
    settled.abort();

    expect(await answer).toEqual({ action: 'cancel' });
    expect(elicitInput).not.toHaveBeenCalled();
  });

  it('cancels a question whose stream never came', async () => {
    const elicitInput = vi.fn();
    const stream = streamWait(false);

    const answer = forwardElicitation(
      running(caller({ elicitation: { form: {} } }, elicitInput, stream)),
      QUESTION,
      signal,
      1_000,
    );
    stream.settle(false);

    expect(await answer).toEqual({ action: 'cancel' });
    expect(elicitInput).not.toHaveBeenCalled();
  });
});
