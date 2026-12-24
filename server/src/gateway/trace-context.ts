import { randomBytes } from 'node:crypto';

// W3C Trace Context (https://www.w3.org/TR/trace-context/), under the un-prefixed `_meta` keys the OpenTelemetry MCP
// conventions carry it in. The same names are its HTTP headers.

/** Names a trace and the span that made the request. */
const TRACEPARENT = 'traceparent';
/** Each vendor's own part of the trace. Means nothing without its traceparent. */
const TRACESTATE = 'tracestate';

/** Bytes in a trace id. */
const TRACE_ID_BYTES = 16;
/** Bytes in a span id. */
const SPAN_ID_BYTES = 8;

/** A traceparent of any version but the forbidden `ff`, whose trace and span ids are not all zeros. */
const VALID_TRACEPARENT = /^(?!ff)[0-9a-f]{2}-(?!0{32})[0-9a-f]{32}-(?!0{16})[0-9a-f]{16}-[0-9a-f]{2}$/;

/** A request's place in a trace, as `_meta` carries it. */
export interface TraceContext {
  traceparent: string;
  tracestate?: string;
}

/**
 * Reads a trace from a request's `_meta` or its headers.
 *
 * @param source - Either one.
 * @returns The trace; undefined when the source has no valid traceparent.
 */
function readTrace(source: Readonly<Record<string, unknown>>): TraceContext | undefined {
  const { [TRACEPARENT]: traceparent, [TRACESTATE]: tracestate } = source;
  const isValid = typeof traceparent === 'string' && VALID_TRACEPARENT.test(traceparent);
  if (!isValid) {
    return undefined;
  }
  return { traceparent, ...(typeof tracestate === 'string' ? { tracestate } : {}) };
}

/**
 * Starts a sampled trace.
 *
 * @returns The trace, with new ids.
 */
function startTrace(): TraceContext {
  const traceId = randomBytes(TRACE_ID_BYTES).toString('hex');
  const spanId = randomBytes(SPAN_ID_BYTES).toString('hex');
  return { traceparent: `00-${traceId}-${spanId}-01` };
}

/**
 * Finds the trace a request belongs to.
 *
 * @param meta - The request's `_meta`.
 * @param headers - Its HTTP headers, by lower-case name.
 * @returns The one its `_meta` names, else the one its headers name, else a new one.
 */
export function traceOf(
  meta: Readonly<Record<string, unknown>>,
  headers: Readonly<Record<string, unknown>>,
): TraceContext {
  return readTrace(meta) ?? readTrace(headers) ?? startTrace();
}

/**
 * Puts a trace in a request's `_meta`, in place of any it has.
 *
 * @param meta - The request's `_meta`; not mutated.
 * @param trace - The trace.
 * @returns The new `_meta`.
 */
export function withTrace(
  meta: Readonly<Record<string, unknown>> | undefined,
  trace: TraceContext,
): Record<string, unknown> {
  const { [TRACEPARENT]: _parent, [TRACESTATE]: _state, ...rest } = meta ?? {};
  return { ...rest, ...trace };
}
