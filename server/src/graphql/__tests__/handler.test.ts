// The /graphql handler in production: anonymous callers may sign in, but only a signed-in operator may read the
// schema (server-kit's useIntrospectionGate). The gate is chosen when the handler is built, so NODE_ENV is stubbed
// around that; dev keeps GraphiQL and open introspection, which the last test pins down.

import { getIntrospectionQuery } from 'graphql';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mintTestKey, signInTestOperator } from '../../auth/__tests__/test-auth.ts';
import { createTestDb } from '../../db/__tests__/test-db.ts';
import type { Database } from '../../db/client.ts';
import { createGraphQLHandler } from '../handler.ts';
import { createHarness, type Harness } from './harness.ts';

/** A document that could introspect: the gate asks `allow` only for these. */
const SCHEMA_QUERY = '{ __schema { types { name } } }';
/** The same, through the other meta field. */
const TYPE_QUERY = '{ __type(name: "Query") { name } }';
/** A field one letter off a real one, so graphql-js would offer a "Did you mean" hint. */
const TYPED_QUERY = '{ routersetatus { version } }';

describe('/graphql in production', () => {
  let database: Database;
  let harness: Harness;
  let operatorToken: string;
  let agentKey: string;
  /** Built with NODE_ENV=production, so the gate is in its plugin list. */
  let prodHandler: ReturnType<typeof createGraphQLHandler>;
  /** Built without it: GraphiQL and open introspection stay, as in dev. */
  let devHandler: ReturnType<typeof createGraphQLHandler>;

  beforeAll(async () => {
    database = await createTestDb();
    harness = await createHarness(database);
    operatorToken = (await signInTestOperator(database.db, harness.auth)).token;
    agentKey = await mintTestKey(database.db, harness.auth);
    vi.stubEnv('NODE_ENV', 'production');
    try {
      prodHandler = createGraphQLHandler(harness.schema, harness.contextFor);
    } finally {
      vi.unstubAllEnvs();
    }
    devHandler = createGraphQLHandler(harness.schema, harness.contextFor);
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await harness.close();
    await database.close();
  });

  /** Posts one operation to a handler, as Express would hand it over. */
  const post = async (handler: ReturnType<typeof createGraphQLHandler>, query: string, headers: HeadersInit = {}) => {
    const res = await handler.fetch(
      new Request('http://localhost/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify({ query }),
      }),
    );
    return { status: res.status, body: await res.json() };
  };

  // Built per call: the describe body runs before `beforeAll`, so a constant here would capture an empty token.
  const asOperator = () => ({ Authorization: `Bearer ${operatorToken}` });
  const asAgent = () => ({ 'x-api-key': agentKey });

  it('refuses an anonymous __schema query', async () => {
    const { body } = await post(prodHandler, SCHEMA_QUERY);
    expect(body.errors?.length).toBeGreaterThan(0);
    expect(body.data?.__schema).toBeUndefined();
  });

  it('refuses an anonymous __type query', async () => {
    const { body } = await post(prodHandler, TYPE_QUERY);
    expect(body.errors?.length).toBeGreaterThan(0);
    expect(body.data?.__type).toBeUndefined();
  });

  it('answers a signed-in operator', async () => {
    const { body } = await post(prodHandler, getIntrospectionQuery(), asOperator());
    expect(body.errors).toBeUndefined();
    expect(body.data.__schema.types.length).toBeGreaterThan(0);
  });

  it('refuses an agent, whose API key reads the operations it was written for', async () => {
    const { body } = await post(prodHandler, SCHEMA_QUERY, asAgent());
    expect(body.errors?.length).toBeGreaterThan(0);
    expect(body.data?.__schema).toBeUndefined();
  });

  it('leaves __typename to everyone', async () => {
    const { body } = await post(prodHandler, '{ __typename }');
    expect(body.errors).toBeUndefined();
    expect(body.data.__typename).toBe('Query');
  });

  it('takes the "Did you mean" hint off a caller it has not let in', async () => {
    const { body: dev } = await post(devHandler, TYPED_QUERY);
    // The typo is close enough that graphql-js offers the real field without the gate…
    expect(JSON.stringify(dev.errors)).toContain('Did you mean');
    // …and the gate takes the hint off in production, for everyone but an operator.
    const { body: prod } = await post(prodHandler, TYPED_QUERY);
    expect(JSON.stringify(prod.errors)).not.toContain('Did you mean');
  });

  it('does not hand a refused caller the validation cache an operator filled', async () => {
    const admitted = await post(prodHandler, SCHEMA_QUERY, asOperator());
    expect(admitted.body.errors).toBeUndefined();
    // Straight after, as nobody: Yoga's cache keys on the rules, and the gate adds one per refused request.
    const refused = await post(prodHandler, SCHEMA_QUERY);
    expect(refused.body.errors?.length).toBeGreaterThan(0);
    expect(refused.body.data?.__schema).toBeUndefined();
  });

  it('refuses two conflicting keys rather than failing as the server', async () => {
    const { status, body } = await post(prodHandler, SCHEMA_QUERY, {
      Authorization: `Bearer ${operatorToken}`,
      'x-api-key': agentKey,
    });
    expect(status).not.toBe(500);
    expect(body.errors?.length).toBeGreaterThan(0);
    expect(body.data?.__schema).toBeUndefined();
  });

  it('leaves development open, so GraphiQL keeps working', async () => {
    const { body } = await post(devHandler, SCHEMA_QUERY);
    expect(body.errors).toBeUndefined();
    expect(body.data.__schema.types.length).toBeGreaterThan(0);
  });
});
