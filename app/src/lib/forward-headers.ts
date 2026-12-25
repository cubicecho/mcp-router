import { forwardHeadersSchema } from '@mcp-router/shared';
import { argsFromLines } from '@/lib/arg-lines';

/**
 * Says why typed text is not a list of client headers a server can be sent.
 *
 * @param text - One header name per line; blank text is a list of none.
 * @returns The first validation message, or undefined when every name is valid.
 */
export function forwardHeadersError(text: string): string | undefined {
  const result = forwardHeadersSchema.safeParse(argsFromLines(text));
  return result.success ? undefined : (result.error.issues[0]?.message ?? 'Invalid header name');
}

/**
 * Reads typed text as the client headers a server is sent.
 *
 * @param text - One header name per line.
 * @returns The names, in lower case.
 * @throws When `forwardHeadersError` has a message for the text.
 */
export function forwardHeadersFromLines(text: string): string[] {
  return forwardHeadersSchema.parse(argsFromLines(text));
}
