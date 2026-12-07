/** The HTTP statuses the router sends, and its UI and tests read. */
export const HttpStatus = {
  Ok: 200,
  Created: 201,
  NoContent: 204,
  Found: 302,
  BadRequest: 400,
  Unauthorized: 401,
  Forbidden: 403,
  NotFound: 404,
  Conflict: 409,
  PayloadTooLarge: 413,
  TooManyRequests: 429,
  InternalServerError: 500,
  BadGateway: 502,
  ServiceUnavailable: 503,
  GatewayTimeout: 504,
} as const;
/** One of the {@link HttpStatus} codes. */
export type HttpStatus = (typeof HttpStatus)[keyof typeof HttpStatus];

/** Why a request failed, as the error envelope's `code`. Callers branch on this, never on the message. */
export const ErrorCode = {
  BadUserInput: 'BAD_USER_INPUT',
  Unauthenticated: 'UNAUTHENTICATED',
  Forbidden: 'FORBIDDEN',
  NotFound: 'NOT_FOUND',
  Conflict: 'CONFLICT',
  /** The server's own failure. GraphQL masks an unexpected error with it, as the kit's ErrorCode does. */
  Internal: 'INTERNAL_SERVER_ERROR',
  /** A downstream MCP server, a registry or npm answered with a failure or could not be reached. */
  UpstreamFailed: 'UPSTREAM_FAILED',
  /** A downstream server is backed off after crashing. */
  Unavailable: 'UNAVAILABLE',
  UpstreamTimeout: 'UPSTREAM_TIMEOUT',
  /** A GraphQL operation too deep, too aliased or too costly to run. A client bug: fix the query. */
  QueryTooComplex: 'QUERY_TOO_COMPLEX',
  /** Too many sign-in attempts from one address; `extensions.retryAfter` says how many seconds to wait. */
  TooManyRequests: 'TOO_MANY_REQUESTS',
} as const;
/** One of the {@link ErrorCode} values. */
export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];
