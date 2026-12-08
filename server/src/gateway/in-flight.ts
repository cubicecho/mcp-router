import type { ElicitRequest, ElicitResult } from '@cubicecho/mcp-host';
import type { InstanceKey } from './instance-key.ts';
import type { UpstreamCaller } from './upstream.ts';

/** The elicitation mode a question that names none is asked in, as the MCP spec has it. */
const DEFAULT_ELICIT_MODE = 'form' as const;
/** The answer for a question no session can take: the server was told no. */
const ACTION_DECLINE = 'decline' as const;
/** The answer for a question nobody answered before its call settled. */
const ACTION_CANCEL = 'cancel' as const;

/** One request the router has running on an instance, and the upstream request it runs for. */
export interface RunningRequest {
  /** The upstream request; absent for the router's own requests (the management API, a closing session). */
  caller?: UpstreamCaller;
  /** Aborts once the request settles, so whatever is waiting on its behalf stops waiting. */
  settled: AbortSignal;
}

/**
 * Counts the requests in flight on each instance, so a server→client message can be pinned on the one that caused it.
 *
 * @remarks
 * Upstream requests share an instance's one connection, and the SDK does not say which request a server's log line or
 * `elicitation/create` belongs to, so a message is pinned on a request only while it is the only one in flight. The
 * pool does this for its own `call()`, but `use()` takes no such options, so the router counts its own `use()`s; every
 * path to a downstream goes through `use()`, and the pool pings only when nothing else is in flight.
 */
export class InFlightLedger {
  private readonly running = new Map<InstanceKey, Set<RunningRequest>>();

  /**
   * Holds a request as in flight on an instance until it settles.
   *
   * @typeParam T - What the request resolves to.
   * @param key - The instance it runs on.
   * @param caller - The upstream request it runs for, if any.
   * @param run - The request.
   * @returns What `run` resolved or rejected with.
   */
  async track<T>(key: InstanceKey, caller: UpstreamCaller | undefined, run: () => Promise<T>): Promise<T> {
    const done = new AbortController();
    const request: RunningRequest = { caller, settled: done.signal };
    const set = this.running.get(key) ?? new Set();
    this.running.set(key, set);
    set.add(request);
    try {
      return await run();
    } finally {
      set.delete(request);
      const isIdle = set.size === 0;
      if (isIdle) {
        this.running.delete(key);
      }
      done.abort();
    }
  }

  /**
   * Names the one request in flight on an instance.
   *
   * @param key - The instance.
   * @returns The request, or undefined when there are none or several — two candidates are no answer.
   */
  sole(key: InstanceKey): RunningRequest | undefined {
    const set = this.running.get(key);
    const isNoneOrSeveral = set?.size !== 1;
    if (isNoneOrSeveral) {
      return undefined;
    }
    const [only] = set;
    return only;
  }
}

/**
 * Waits for a 2025 session's GET stream, giving up when the call it is for is gone.
 *
 * @param wait - The session's own wait, bounded by its timeout.
 * @param gone - Aborts when the call settled or the downstream gave up.
 * @returns True once the stream is held; false when the wait ran out or `gone` aborted first.
 */
function streamOrGone(wait: Promise<boolean>, gone: AbortSignal): Promise<boolean> {
  if (gone.aborted) {
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    const stop = () => resolve(false);
    gone.addEventListener('abort', stop, { once: true });
    wait.then(
      (held) => {
        gone.removeEventListener('abort', stop);
        resolve(held);
      },
      () => resolve(false),
    );
  });
}

/**
 * Asks the upstream client behind a request what a downstream server asked the router.
 *
 * @param request - The one request in flight on the instance that asked, if one can be named.
 * @param params - The `elicitation/create` params, forwarded untouched.
 * @param signal - Aborts when the downstream gives up on its question.
 * @param timeoutMs - How long the upstream client may take; the call that caused the question is on the same clock.
 * @returns The upstream client's answer. `decline` when no request can be named, it is a 2026-07-28 request (no
 * session to ask through), or its client did not declare the mode asked for; `cancel` when the call settled, or the
 * downstream gave up, before anyone answered.
 *
 * @remarks
 * Sent on the session's GET stream rather than tied to the request, as the router always has. A question asked before
 * the client holds that stream is held back until it does (mcp-host's `waitForStream`), since the call would otherwise
 * hang on an answer nobody was asked for. The wait is on the call's clock, like the question.
 *
 * A 2026-07-28 request is declined rather than turned into an `input_required` result: the downstream is waiting
 * inside the call for its answer, and a result that ends the upstream call would leave it waiting on nobody.
 */
export async function forwardElicitation(
  request: RunningRequest | undefined,
  params: ElicitParams,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<ElicitResult> {
  const caller = request?.caller;
  const session = caller?.session;
  const declared = caller?.server.getClientCapabilities()?.elicitation;
  const isModeDeclared = Boolean(declared?.[params.mode ?? DEFAULT_ELICIT_MODE]);
  const cannotAsk = !request || !caller || !session || isModeDeclared === false;
  if (cannotAsk) {
    return { action: ACTION_DECLINE };
  }
  const gone = AbortSignal.any([signal, request.settled]);
  const isStreamHeld = await streamOrGone(session.waitForStream(timeoutMs), gone);
  if (isStreamHeld === false) {
    return { action: ACTION_CANCEL };
  }
  try {
    return await caller.server.elicitInput(params, { signal: gone, timeout: timeoutMs });
  } catch (cause) {
    if (gone.aborted) {
      return { action: ACTION_CANCEL };
    }
    throw cause;
  }
}

/** The params of an `elicitation/create`, as the downstream sent them and the upstream server sends them on. */
type ElicitParams = ElicitRequest['params'];
