import { ProtocolError, ProtocolErrorCode, SdkError, SdkErrorCode } from '@cubicecho/mcp-host';
import type { Isolation } from '@mcp-router/shared';
import { errorDetailMessage } from '../core/errors.ts';
import type { ActivityRecord } from './activity-log.ts';
import type { CallerForwarding } from './caller-context.ts';
import type { WithClient } from './downstream.ts';
import type { OutputSchemas } from './output-schemas.ts';
import { type RecordedCallContext, recordedCall } from './recorded-call.ts';
import type { HandleDeps } from './session-handles.ts';

/**
 * The JSON-RPC codes a downstream client's own timeout and lost connection are answered upstream with: the
 * implementation-defined server-error codes the SDK has always sent for them (-32001 and -32000), since
 * `ProtocolErrorCode` names neither.
 */
const SDK_ERROR_CODES: Readonly<Partial<Record<SdkErrorCode, number>>> = {
  [SdkErrorCode.RequestTimeout]: -32001,
  [SdkErrorCode.ConnectionClosed]: -32000,
};

/**
 * Turns a downstream failure into a proper MCP error for the upstream client.
 *
 * @param err - The thrown value.
 * @returns A downstream's own protocol error unchanged, so its code, message and data cross as they came; a client-side
 * timeout or closed connection with its code from {@link SDK_ERROR_CODES}. Anything else is an InternalError carrying
 * its message and detail.
 */
export function toProtocolError(err: unknown): ProtocolError {
  if (ProtocolError.isInstance(err)) {
    return err;
  }
  const sdkCode = SdkError.isInstance(err) ? SDK_ERROR_CODES[err.code] : undefined;
  if (sdkCode !== undefined) {
    return new ProtocolError(sdkCode, errorDetailMessage(err));
  }
  return new ProtocolError(ProtocolErrorCode.InternalError, errorDetailMessage(err));
}

/** What a proxy server needs from the manager, by server name as the endpoint exposes it. */
export interface ProxyDeps extends HandleDeps {
  withClient: WithClient;
  /** How the named server's callers share its instance, read per request so an edit applies at once. */
  isolation: (name: string) => Isolation;
  /** What the named server is told about its caller, read per request; null when it is told nothing. */
  forwarding: (name: string) => CallerForwarding | null;
  /** Notes how many tools the named server last listed. */
  recordToolCount: (name: string, count: number) => void;
  /** Writes an entry to the named server's activity log. */
  recordActivity: (name: string, entry: ActivityRecord) => void;
  /** How long one `tools/call` to the named server may take, in ms. */
  callTimeoutMs: (name: string) => number;
  /** Notes that the 2025 session `session` holds a subscription to `uri` on the named server (see `SubscriptionLedger`). */
  holdSubscription: (name: string, uri: string, session: string) => void;
  /** Lets go of one; true when nobody holds `uri` any longer, which is when the downstream should be told. */
  releaseSubscription: (name: string, uri: string, session: string) => boolean;
  /** What the endpoint's tools said they answer, for a call's result to be projected against. */
  outputSchemas: OutputSchemas;
}

/**
 * Run a downstream call, recording its params, result or error, and timing to the server's activity log.
 *
 * @typeParam T - What the call resolves to.
 * @param deps - Holds the activity log.
 * @param name - The server whose log gets the entry.
 * @param ctx - What the entry says about the call.
 * @param run - The call.
 * @returns What `run` resolved to.
 * @throws A ProtocolError for any failure, once it is recorded.
 */
export async function track<T>(
  deps: ProxyDeps,
  name: string,
  ctx: RecordedCallContext,
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await recordedCall((entry) => deps.recordActivity(name, entry), ctx, run);
  } catch (err) {
    throw toProtocolError(err);
  }
}
