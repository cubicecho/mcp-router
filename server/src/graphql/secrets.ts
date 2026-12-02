import { forbidden } from '@cubicecho/server-kit/graphql';
import { type ServerTransport, TRANSPORT_STDIO, TRANSPORT_STREAMABLE_HTTP } from '@mcp-router/shared';
import { rule } from '@vantreeseba/graphql-casl';
import { assertObjectType, type GraphQLFieldResolver, type GraphQLNamedType } from 'graphql';
import type { Context } from '../core/context.ts';
import { isRecord } from '../core/is-record.ts';

// What servers and their workspace overrides are run with holds credentials: env vars, headers, and arguments or URLs with
// a token in them. Only a caller who may manage servers reads it. Anyone else is answered without it, and may not ask a
// list to be filtered, ordered or grouped by it, which would give it away one guess at a time.

/** The columns that hold credentials. */
const SECRET_KEYS: ReadonlySet<string> = new Set(['env', 'transport', 'args', 'headers', 'url']);

/** Where a remote is, for a caller who may not know. `.invalid` is reserved, so it is no host. */
const HIDDEN_URL = 'https://hidden.invalid/';

/**
 * Answers a server's transport without what it runs or where it is: only its kind, in the shape of one, which clients
 * check.
 *
 * @param value - The transport.
 * @returns One of the same kind, empty.
 */
function emptyTransport(value: unknown): ServerTransport {
  return isRecord(value) && value.type === TRANSPORT_STREAMABLE_HTTP
    ? { type: TRANSPORT_STREAMABLE_HTTP, url: HIDDEN_URL, headers: {} }
    : { type: TRANSPORT_STDIO, command: '', args: [] };
}

/** What a caller who may not manage servers is answered, by type and field. */
const MASKS: Readonly<Record<string, Readonly<Record<string, (value: unknown) => unknown>>>> = {
  Server: { transport: emptyTransport, env: () => ({}) },
  WorkspaceMember: { env: () => null, args: () => null, headers: () => null, url: () => null },
};

/**
 * Reads a field a type has no resolver for, as GraphQL's default resolver would.
 *
 * @param parent - The row.
 * @param name - The field.
 * @returns The row's value, or undefined when the parent is no row.
 */
function ownField(parent: unknown, name: string): unknown {
  if (isRecord(parent)) {
    return parent[name];
  }
  return undefined;
}

/**
 * Masks the credentials on a generated schema's types, in place.
 *
 * @param types - The generated types, by name.
 */
export function maskSecrets(types: Readonly<Record<string, GraphQLNamedType>>): void {
  for (const [typeName, masks] of Object.entries(MASKS)) {
    const fields = assertObjectType(types[typeName]).getFields();
    for (const [name, mask] of Object.entries(masks)) {
      const field = fields[name];
      if (field === undefined) {
        throw new Error(`${typeName}.${name} is masked and does not exist.`);
      }
      const { resolve } = field;
      const masked: GraphQLFieldResolver<unknown, Context> = (parent, args, ctx, info) => {
        const value = resolve ? resolve(parent, args, ctx, info) : ownField(parent, name);
        return ctx.canManage ? value : mask(value);
      };
      field.resolve = masked;
    }
  }
}

/** The arguments that name columns as enum values, not as keys. */
const COLUMN_LIST_ARGS: ReadonlySet<string> = new Set(['distinct', 'groupBy']);

/**
 * Whether a list's arguments name a column that holds credentials, however deep: a filter's or an order's key, or a value
 * of `distinct`.
 *
 * @param value - The arguments, or a part of them.
 * @returns True when one is named.
 */
function namesSecret(value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.some(namesSecret);
  }
  return (
    isRecord(value) &&
    Object.entries(value).some(([key, part]) => {
      const columns = COLUMN_LIST_ARGS.has(key) ? [part].flat() : [];
      const listsSecret = columns.some((column) => typeof column === 'string' && SECRET_KEYS.has(column));
      return SECRET_KEYS.has(key) || listsSecret || namesSecret(part);
    })
  );
}

/** A read whose arguments don't reach for credentials, unless the caller may see them. */
export const readsNoSecrets = rule(
  (_parent, args, ctx: Context) => {
    const isProbing = ctx.canManage === false && namesSecret(args);
    return isProbing
      ? forbidden('Only someone who may manage servers can filter or sort by what they run with.')
      : true;
  },
  { name: 'readsNoSecrets' },
);
