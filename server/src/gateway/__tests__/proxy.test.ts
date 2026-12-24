import { type McpServer, ProtocolEra, ProtocolError, ProtocolErrorCode } from '@cubicecho/mcp-host';
import { BOTH_ERAS, type Client, connectLegacy } from '@cubicecho/mcp-host/testing';
import { type ActivityEntry, CallVia, ISOLATION_SHARED } from '@mcp-router/shared';
import type {
  Client as DownstreamSdkClient,
  Progress,
  RequestOptions,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { httpUpstreamFailed } from '../../core/errors.ts';
import { type AggregateDeps, registerAggregate } from '../aggregate-proxy.ts';
import { PROXY_CAPABILITIES, proxyCapabilities } from '../capability.ts';
import { registerDirect } from '../direct-proxy.ts';
import { type EndpointIdentity, McpEndpoint } from '../endpoint.ts';
import { mergeInstructions } from '../instructions.ts';
import { McpMethod } from '../mcp-method.ts';
import { OutputSchemas } from '../output-schemas.ts';
import { SubscriptionLedger } from '../subscriptions.ts';
import type { ProxyDeps } from '../track.ts';
import type { UpstreamSession } from '../upstream.ts';
import { withListRequests } from './fixtures/fake-downstream.ts';

type RecordedActivity = ActivityEntry & { name: string };
/** Connects a test client to an endpoint on one era. */
type Connect = (target: McpEndpoint) => Promise<Client>;

/** Every endpoint a test built, closed after it. */
const open: McpEndpoint[] = [];

afterEach(async () => {
  await Promise.all(open.splice(0).map((endpoint) => endpoint.close()));
});

/**
 * Serves a proxy on an endpoint of its own, as the router does.
 *
 * @param register - Fills each instance.
 * @param [identity] - What the instance advertises beyond the default union of every surface.
 * @param [onSessionClose] - Told when a 2025 session ends.
 * @returns The endpoint; closed after the test.
 */
function endpointOf(
  register: (server: McpServer, session: UpstreamSession | undefined) => void,
  identity: Partial<EndpointIdentity> = {},
  onSessionClose?: (id: string) => void,
): McpEndpoint {
  const endpoint = new McpEndpoint({
    identify: () => ({ name: 'test', capabilities: PROXY_CAPABILITIES, ...identity }),
    register,
    settings: () => ({ sessionIdleTimeoutMs: 60_000, maxSessions: 100 }),
    onSessionClose,
  });
  open.push(endpoint);
  return endpoint;
}

/**
 * Links a real MCP client to an endpoint, with no port.
 *
 * @param endpoint - The endpoint under test.
 * @param [connect] - Pins the era; the 2025 handshake unless a test runs on both.
 * @returns The connected client, and a close.
 */
async function connect(endpoint: McpEndpoint, connect: Connect = connectLegacy) {
  const client = await connect(endpoint);
  return { client, close: () => client.close() };
}

/**
 * Connects a client to a direct proxy for the server `demo`.
 *
 * @param deps - What the proxy reaches the server through.
 * @param [connector] - Pins the era.
 * @returns The connected client, and a close.
 */
const connectProxyOn = (deps: ProxyDeps, connector?: Connect) =>
  connect(
    endpointOf((server, session) => registerDirect(server, 'demo', deps, session)),
    connector,
  );

/**
 * Connects a client to an aggregate proxy.
 *
 * @param deps - What the proxy reaches its members through, and their names.
 * @param [connector] - Pins the era.
 * @returns The connected client, and a close.
 */
const connectAggregateOn = (deps: AggregateDeps, connector?: Connect) =>
  connect(
    endpointOf((server, session) => registerAggregate(server, deps, session)),
    connector,
  );

/** A direct proxy on the 2025 handshake, for what only that era has. */
const connectProxy = (deps: ProxyDeps) => connectProxyOn(deps);
/** An aggregate on the 2025 handshake, for what only that era has. */
const connectAggregate = (deps: AggregateDeps) => connectAggregateOn(deps);

/**
 * Collects recorded activity, tagged with the server it was recorded under.
 *
 * @returns The entries so far, and a `recordActivity` that appends to them.
 */
function collector() {
  const activity: RecordedActivity[] = [];
  const record = (name: string, entry: Omit<ActivityEntry, 'id'>) => {
    activity.push({ ...entry, id: activity.length + 1, name });
  };
  return { activity, record };
}

/**
 * Stands a few client methods in for a whole downstream client.
 *
 * @param methods - The methods the test exercises, typed as the real client's.
 * @returns The fake, as a client; calling a method it lacks throws.
 *
 * @remarks
 * The SDK client cannot be built without a connection, so this is the one place the fake is asserted to be one.
 */
function clientOf(methods: Partial<DownstreamSdkClient>): DownstreamSdkClient {
  return withListRequests(methods) as DownstreamSdkClient;
}

/**
 * Builds ProxyDeps over a stubbed downstream client.
 *
 * @param fakeClient - The client every call is made against; null when `overrides.withClient` supplies its own.
 * @param [overrides] - The deps a test replaces.
 * @returns The deps, with a subscription ledger and an output-schema record of their own.
 */
function stubDeps(fakeClient: Partial<DownstreamSdkClient> | null, overrides: Partial<ProxyDeps> = {}): ProxyDeps {
  // A ledger of its own, so the sessions of one test count against each other and no other test's.
  const ledger = new SubscriptionLedger();
  return {
    withClient: async (_name, run) => run(clientOf(fakeClient ?? {})),
    recordToolCount: () => {},
    recordActivity: () => {},
    callTimeoutMs: () => 60_000,
    holdSubscription: (name, uri, session) => ledger.hold(name, uri, session),
    releaseSubscription: (name, uri, session) => ledger.release(name, uri, session),
    outputSchemas: new OutputSchemas(),
    isolation: () => ISOLATION_SHARED,
    forwarding: () => null,
    openHandle: () => Promise.reject(new Error('not isolated')),
    closeHandle: () => Promise.reject(new Error('not isolated')),
    withHandle: () => Promise.reject(new Error('not isolated')),
    ...overrides,
  };
}

for (const [era, connectEra] of BOTH_ERAS) {
  describe(`proxy activity recording, ${era} era`, () => {
    const connectProxy = (deps: ProxyDeps) => connectProxyOn(deps, connectEra);
    it('records successful calls but not routine list successes', async () => {
      const { activity, record } = collector();
      const fakeClient: Partial<DownstreamSdkClient> = {
        listTools: async () => ({ tools: [{ name: 'echo', inputSchema: { type: 'object' } }] }),
        callTool: async (params: { arguments?: { msg?: string } }) => ({
          content: [{ type: 'text', text: `echo:${params.arguments?.msg}` }],
        }),
      };
      const { client, close } = await connectProxy(stubDeps(fakeClient, { recordActivity: record }));

      await client.listTools();
      await client.callTool({ name: 'echo', arguments: { msg: 'hi' } });
      await close();

      expect(activity).toHaveLength(1);
      expect(activity[0]).toMatchObject({
        name: 'demo',
        method: McpMethod.ToolsCall,
        target: 'echo',
        via: CallVia.Direct,
        ok: true,
      });
      expect(activity[0]?.result).toMatchObject({ content: [{ type: 'text', text: 'echo:hi' }] });
      expect(typeof activity[0]?.durationMs).toBe('number');
    });

    it('surfaces HttpError detail (e.g. a stderr tail) in the recorded error', async () => {
      const { activity, record } = collector();
      const deps = stubDeps(null, {
        recordActivity: record,
        withClient: async () => {
          throw httpUpstreamFailed('Failed to connect to server "demo"', 'Traceback: ModuleNotFoundError: mcp');
        },
      });
      const { client, close } = await connectProxy(deps);

      await expect(client.callTool({ name: 'echo' })).rejects.toThrow(/ModuleNotFoundError/);
      await close();

      expect(activity).toHaveLength(1);
      expect(activity[0]?.error).toContain('ModuleNotFoundError');
    });

    it('records a failed direct list', async () => {
      const { activity, record } = collector();
      const fakeClient: Partial<DownstreamSdkClient> = {
        listTools: async () => {
          throw new Error('connection reset');
        },
      };
      const { client, close } = await connectProxy(stubDeps(fakeClient, { recordActivity: record }));

      await expect(client.listTools()).rejects.toThrow();
      await close();

      expect(activity).toHaveLength(1);
      expect(activity[0]).toMatchObject({ method: McpMethod.ToolsList, ok: false });
      expect(activity[0]?.error).toContain('connection reset');
    });

    it('records a failed tool call with its error message', async () => {
      const { activity, record } = collector();
      const fakeClient: Partial<DownstreamSdkClient> = {
        callTool: async () => {
          throw new Error('downstream boom');
        },
      };
      const { client, close } = await connectProxy(stubDeps(fakeClient, { recordActivity: record }));

      await expect(client.callTool({ name: 'broken' })).rejects.toThrow();
      await close();

      expect(activity).toHaveLength(1);
      expect(activity[0]).toMatchObject({ method: McpMethod.ToolsCall, target: 'broken', ok: false });
      expect(activity[0]?.error).toContain('downstream boom');
    });

    it('records a tool call that resolves with isError as a failure', async () => {
      const { activity, record } = collector();
      const fakeClient: Partial<DownstreamSdkClient> = {
        callTool: async () => ({ content: [{ type: 'text', text: 'boom' }], isError: true }),
      };
      const { client, close } = await connectProxy(stubDeps(fakeClient, { recordActivity: record }));

      const result = await client.callTool({ name: 'echo', arguments: {} });
      await close();

      // The isError result must still reach the client unmodified.
      expect(result).toMatchObject({ isError: true, content: [{ type: 'text', text: 'boom' }] });
      expect(activity).toHaveLength(1);
      expect(activity[0]).toMatchObject({ method: McpMethod.ToolsCall, target: 'echo', ok: false });
      expect(activity[0]?.error).toContain('boom');
    });

    it('records a failed tool that answered only in structuredContent with that content as its error', async () => {
      const { activity, record } = collector();
      const fakeClient: Partial<DownstreamSdkClient> = {
        callTool: async () => ({ content: [], structuredContent: { reason: 'quota exceeded' }, isError: true }),
      };
      const { client, close } = await connectProxy(stubDeps(fakeClient, { recordActivity: record }));

      await client.callTool({ name: 'echo', arguments: {} });
      await close();

      expect(activity[0]).toMatchObject({ method: McpMethod.ToolsCall, ok: false });
      expect(activity[0]?.error).toContain('quota exceeded');
    });

    it('serves a capability-less list as an empty result, resetting the tool count, without recording it', async () => {
      const { activity, record } = collector();
      const toolCounts: Record<string, number> = {};
      const fakeClient: Partial<DownstreamSdkClient> = {
        listTools: async () => {
          throw new ProtocolError(ProtocolErrorCode.MethodNotFound, 'no tools here');
        },
      };
      const deps = stubDeps(fakeClient, {
        recordActivity: record,
        recordToolCount: (name, count) => {
          toolCounts[name] = count;
        },
      });
      const { client, close } = await connectProxy(deps);

      const result = await client.listTools();
      await close();

      expect(result.tools).toEqual([]);
      expect(toolCounts.demo).toBe(0);
      expect(activity).toEqual([]);
    });
  });
}

for (const [era, connectEra] of BOTH_ERAS) {
  describe(`aggregate activity recording, ${era} era`, () => {
    const connectAggregate = (deps: AggregateDeps) => connectAggregateOn(deps, connectEra);
    it('records a routed tools/call under the owning server and honors isError', async () => {
      const { activity, record } = collector();
      const fakeClient: Partial<DownstreamSdkClient> = {
        callTool: async () => ({ content: [{ type: 'text', text: 'nope' }], isError: true }),
      };
      const deps: AggregateDeps = { ...stubDeps(fakeClient, { recordActivity: record }), serverNames: () => ['alpha'] };
      const { client, close } = await connectAggregate(deps);

      await client.callTool({ name: 'alpha__echo', arguments: {} });
      await close();

      expect(activity).toHaveLength(1);
      expect(activity[0]).toMatchObject({
        name: 'alpha',
        method: McpMethod.ToolsCall,
        target: 'echo',
        via: CallVia.Aggregate,
        ok: false,
      });
      expect(activity[0]?.error).toContain('nope');
    });

    it('does not record routine aggregate list fan-outs', async () => {
      const { activity, record } = collector();
      const fakeClient: Partial<DownstreamSdkClient> = {
        listTools: async () => ({ tools: [{ name: 'echo', inputSchema: { type: 'object' } }] }),
      };
      const deps: AggregateDeps = {
        ...stubDeps(fakeClient, { recordActivity: record }),
        serverNames: () => ['alpha', 'beta'],
      };
      const { client, close } = await connectAggregate(deps);

      const result = await client.listTools();
      await close();

      expect(result.tools.map((t) => t.name).sort()).toEqual(['alpha__echo', 'beta__echo']);
      expect(activity).toEqual([]);
    });

    it('merges and namespaces resource templates across servers', async () => {
      const fakeClient: Partial<DownstreamSdkClient> = {
        listResourceTemplates: async () => ({
          resourceTemplates: [{ uriTemplate: 'file:///{path}', name: 'Files' }],
        }),
      };
      const deps: AggregateDeps = {
        ...stubDeps(fakeClient),
        serverNames: () => ['alpha', 'beta'],
      };
      const { client, close } = await connectAggregate(deps);

      const result = await client.listResourceTemplates();
      await close();

      expect(result.resourceTemplates).toEqual([
        { uriTemplate: 'alpha__file:///{path}', name: 'alpha__Files' },
        { uriTemplate: 'beta__file:///{path}', name: 'beta__Files' },
      ]);
    });

    it('drains every page of a paginating downstream list', async () => {
      const { activity, record } = collector();
      const toolCounts: Record<string, number> = {};
      const fakeClient: Partial<DownstreamSdkClient> = {
        listTools: async (params?: { cursor?: string }) =>
          params?.cursor === 'page2'
            ? { tools: [{ name: 'two', inputSchema: { type: 'object' } }] }
            : { tools: [{ name: 'one', inputSchema: { type: 'object' } }], nextCursor: 'page2' },
      };
      const deps: AggregateDeps = {
        ...stubDeps(fakeClient, {
          recordActivity: record,
          recordToolCount: (name, count) => {
            toolCounts[name] = count;
          },
        }),
        serverNames: () => ['alpha'],
      };
      const { client, close } = await connectAggregate(deps);

      const result = await client.listTools();
      await close();

      expect(result.tools.map((t) => t.name)).toEqual(['alpha__one', 'alpha__two']);
      expect(toolCounts.alpha).toBe(2);
      expect(activity).toEqual([]);
    });

    it('skips and records a downstream that repeats a tools/list cursor, rather than truncating it', async () => {
      const { activity, record } = collector();
      const loopingClient: Partial<DownstreamSdkClient> = {
        listTools: async () => ({ tools: [{ name: 'again', inputSchema: { type: 'object' } }], nextCursor: 'same' }),
      };
      const deps: AggregateDeps = {
        ...stubDeps(loopingClient, { recordActivity: record }),
        serverNames: () => ['alpha'],
      };
      const { client, close } = await connectAggregate(deps);

      const result = await client.listTools();
      await close();

      expect(result.tools).toEqual([]);
      expect(activity).toHaveLength(1);
      expect(activity[0]).toMatchObject({
        name: 'alpha',
        method: McpMethod.ToolsList,
        via: CallVia.Aggregate,
        ok: false,
      });
      expect(activity[0]?.error).toContain('repeated the tools/list cursor');
    });

    it('skips and records a downstream that repeats a resources/list cursor, rather than truncating it', async () => {
      const { activity, record } = collector();
      const loopingClient: Partial<DownstreamSdkClient> = {
        listResources: async () => ({ resources: [{ uri: 'file:///again', name: 'again' }], nextCursor: 'same' }),
      };
      const deps: AggregateDeps = {
        ...stubDeps(loopingClient, { recordActivity: record }),
        serverNames: () => ['alpha'],
      };
      const { client, close } = await connectAggregate(deps);

      const result = await client.listResources();
      await close();

      expect(result.resources).toEqual([]);
      expect(activity).toHaveLength(1);
      expect(activity[0]).toMatchObject({
        name: 'alpha',
        method: McpMethod.ResourcesList,
        via: CallVia.Aggregate,
        ok: false,
      });
      expect(activity[0]?.error).toContain('repeated the resources/list cursor');
    });

    it('records a server that errors during the aggregate list fan-out, and still serves the rest', async () => {
      const { activity, record } = collector();
      const goodClient: Partial<DownstreamSdkClient> = {
        listTools: async () => ({ tools: [{ name: 'echo', inputSchema: { type: 'object' } }] }),
      };
      const badClient: Partial<DownstreamSdkClient> = {
        listTools: async () => {
          throw new Error('connect ECONNREFUSED');
        },
      };
      const deps: AggregateDeps = {
        ...stubDeps(null, {
          recordActivity: record,
          withClient: async (name, run) => run(clientOf(name === 'bad' ? badClient : goodClient)),
        }),
        serverNames: () => ['bad', 'good'],
      };
      const { client, close } = await connectAggregate(deps);

      const result = await client.listTools();
      await close();

      expect(result.tools.map((t) => t.name)).toEqual(['good__echo']);
      expect(activity).toHaveLength(1);
      expect(activity[0]).toMatchObject({
        name: 'bad',
        method: McpMethod.ToolsList,
        via: CallVia.Aggregate,
        ok: false,
      });
      expect(activity[0]?.error).toContain('ECONNREFUSED');
    });
  });
}

for (const [era, connectEra] of BOTH_ERAS) {
  describe(`completions passthrough, ${era} era`, () => {
    const connectProxy = (deps: ProxyDeps) => connectProxyOn(deps, connectEra);
    const connectAggregate = (deps: AggregateDeps) => connectAggregateOn(deps, connectEra);
    it('forwards a completion request on the per-server endpoint', async () => {
      const fakeClient: Partial<DownstreamSdkClient> = {
        complete: async ({ ref }) => {
          const refName = ref.type === 'ref/prompt' ? ref.name : ref.uri;
          return { completion: { values: [`${refName}:done`] } };
        },
      };
      const { client, close } = await connectProxy(stubDeps(fakeClient));

      const result = await client.complete({
        ref: { type: 'ref/prompt', name: 'greet' },
        argument: { name: 'who', value: 'a' },
      });
      await close();

      expect(result.completion.values).toEqual(['greet:done']);
    });

    it('returns empty values when the downstream lacks the completions capability', async () => {
      const fakeClient: Partial<DownstreamSdkClient> = {
        complete: async () => {
          throw new ProtocolError(ProtocolErrorCode.MethodNotFound, 'no completions');
        },
      };
      const { client, close } = await connectProxy(stubDeps(fakeClient));

      const result = await client.complete({
        ref: { type: 'ref/resource', uri: 'file:///x' },
        argument: { name: 'p', value: '' },
      });
      await close();

      expect(result.completion.values).toEqual([]);
    });

    it('strips the namespace off a completion ref and routes to the owning server', async () => {
      let seenRef: unknown;
      const fakeClient: Partial<DownstreamSdkClient> = {
        complete: async (params: { ref: unknown }) => {
          seenRef = params.ref;
          return { completion: { values: ['ok'] } };
        },
      };
      const deps: AggregateDeps = { ...stubDeps(fakeClient), serverNames: () => ['alpha', 'beta'] };
      const { client, close } = await connectAggregate(deps);

      const result = await client.complete({
        ref: { type: 'ref/prompt', name: 'alpha__greet' },
        argument: { name: 'who', value: '' },
      });
      await close();

      expect(seenRef).toEqual({ type: 'ref/prompt', name: 'greet' });
      expect(result.completion.values).toEqual(['ok']);
    });
  });
}

describe('resource subscriptions', () => {
  it('forwards subscribe and unsubscribe on the per-server endpoint', async () => {
    const calls: Array<[string, string]> = [];
    const fakeClient: Partial<DownstreamSdkClient> = {
      subscribeResource: async (p: { uri: string }) => {
        calls.push(['sub', p.uri]);
        return {};
      },
      unsubscribeResource: async (p: { uri: string }) => {
        calls.push(['unsub', p.uri]);
        return {};
      },
    };
    const { client, close } = await connectProxy(stubDeps(fakeClient));

    await client.subscribeResource({ uri: 'file:///x' });
    await client.unsubscribeResource({ uri: 'file:///x' });
    await close();

    expect(calls).toEqual([
      ['sub', 'file:///x'],
      ['unsub', 'file:///x'],
    ]);
  });

  it('strips the namespace off a subscribed resource uri on the aggregate', async () => {
    let seen: string | undefined;
    const fakeClient: Partial<DownstreamSdkClient> = {
      subscribeResource: async (p: { uri: string }) => {
        seen = p.uri;
        return {};
      },
    };
    const deps: AggregateDeps = { ...stubDeps(fakeClient), serverNames: () => ['alpha'] };
    const { client, close } = await connectAggregate(deps);

    await client.subscribeResource({ uri: 'alpha__file:///x' });
    await close();

    expect(seen).toBe('file:///x');
  });
  it('keeps a subscription another session still holds when one session unsubscribes', async () => {
    const calls: Array<[string, string]> = [];
    const fakeClient: Partial<DownstreamSdkClient> = {
      subscribeResource: async (p: { uri: string }) => {
        calls.push(['sub', p.uri]);
        return {};
      },
      unsubscribeResource: async (p: { uri: string }) => {
        calls.push(['unsub', p.uri]);
        return {};
      },
    };
    // One deps for both sessions: they share a downstream connection, as two clients of /mcp do.
    const deps: AggregateDeps = { ...stubDeps(fakeClient), serverNames: () => ['alpha'] };
    const first = await connectAggregate(deps);
    const second = await connectAggregate(deps);

    await first.client.subscribeResource({ uri: 'alpha__file:///x' });
    await second.client.subscribeResource({ uri: 'alpha__file:///x' });
    await first.client.unsubscribeResource({ uri: 'alpha__file:///x' });
    // The second session is still subscribed, so the downstream has not been told.
    expect(calls).toEqual([
      ['sub', 'file:///x'],
      ['sub', 'file:///x'],
    ]);

    await second.client.unsubscribeResource({ uri: 'alpha__file:///x' });
    await Promise.all([first.close(), second.close()]);

    expect(calls.at(-1)).toEqual(['unsub', 'file:///x']);
  });

  it('counts the per-server endpoint and the aggregate against one another', async () => {
    const calls: string[] = [];
    const fakeClient: Partial<DownstreamSdkClient> = {
      subscribeResource: async () => {
        calls.push('sub');
        return {};
      },
      unsubscribeResource: async () => {
        calls.push('unsub');
        return {};
      },
    };
    const deps: AggregateDeps = { ...stubDeps(fakeClient), serverNames: () => ['demo'] };
    const direct = await connectProxy(deps);
    const aggregate = await connectAggregate(deps);

    await direct.client.subscribeResource({ uri: 'file:///x' });
    await aggregate.client.subscribeResource({ uri: 'demo__file:///x' });
    await direct.client.unsubscribeResource({ uri: 'file:///x' });
    await Promise.all([direct.close(), aggregate.close()]);

    expect(calls).toEqual(['sub', 'sub']);
  });

  it("lets go of a closed session's subscriptions, so the last holder's unsubscribe reaches the downstream", async () => {
    const calls: string[] = [];
    const fakeClient: Partial<DownstreamSdkClient> = {
      subscribeResource: async () => {
        calls.push('sub');
        return {};
      },
      unsubscribeResource: async () => {
        calls.push('unsub');
        return {};
      },
    };
    const ledger = new SubscriptionLedger();
    const deps: AggregateDeps = {
      ...stubDeps(fakeClient, {
        holdSubscription: (name, uri, session) => ledger.hold(name, uri, session),
        releaseSubscription: (name, uri, session) => ledger.release(name, uri, session),
      }),
      serverNames: () => ['alpha'],
    };
    const released: string[] = [];
    const endpoint = endpointOf(
      (server, session) => registerAggregate(server, deps, session),
      {},
      (id) => {
        released.push(id);
        ledger.releaseAll(id);
      },
    );
    const gone = await connectLegacy(endpoint);
    const staying = await connectLegacy(endpoint);

    await gone.subscribeResource({ uri: 'alpha__file:///x' });
    await staying.subscribeResource({ uri: 'alpha__file:///x' });
    // A client that ends its session sends DELETE, which mcp-host reports as the session closing.
    await (gone.transport as StreamableHTTPClientTransport).terminateSession();
    await gone.close();
    await vi.waitFor(() => expect(released).toHaveLength(1));
    await staying.unsubscribeResource({ uri: 'alpha__file:///x' });
    await staying.close();

    expect(calls).toEqual(['sub', 'sub', 'unsub']);
  });
});

for (const [era, connectEra] of BOTH_ERAS) {
  describe(`proxied tool calls, ${era} era`, () => {
    const connectProxy = (deps: ProxyDeps) => connectProxyOn(deps, connectEra);
    const connectAggregate = (deps: AggregateDeps) => connectAggregateOn(deps, connectEra);
    it("sends the call downstream with the caller's abort signal and the server's call timeout", async () => {
      let options: RequestOptions | undefined;
      const fakeClient: Partial<DownstreamSdkClient> = {
        callTool: async (_params: unknown, opts: RequestOptions) => {
          options = opts;
          return { content: [] };
        },
      };
      const deps: AggregateDeps = {
        ...stubDeps(fakeClient, { callTimeoutMs: (name) => (name === 'alpha' ? 900_000 : 1) }),
        serverNames: () => ['alpha'],
      };
      const { client, close } = await connectAggregate(deps);

      await client.callTool({ name: 'alpha__slow' });
      await close();

      expect(options?.timeout).toBe(900_000);
      expect(options?.signal).toBeInstanceOf(AbortSignal);
      // The caller asked for no progress, so none is asked of the downstream.
      expect(options?.onprogress).toBeUndefined();
    });

    it('cancels the downstream call when the caller cancels', async () => {
      let downstream: AbortSignal | undefined;
      let started: () => void = () => {};
      const running = new Promise<void>((resolve) => {
        started = resolve;
      });
      const fakeClient: Partial<DownstreamSdkClient> = {
        callTool: (_params: unknown, opts: RequestOptions) =>
          new Promise((_resolve, reject) => {
            downstream = opts.signal;
            opts.signal?.addEventListener('abort', () => reject(new Error('aborted')));
            started();
          }),
      };
      const { client, close } = await connectProxy(stubDeps(fakeClient));

      const caller = new AbortController();
      const call = client.callTool({ name: 'slow' }, { signal: caller.signal });
      await running;
      caller.abort();

      await expect(call).rejects.toThrow();
      await vi.waitFor(() => expect(downstream?.aborted).toBe(true));
      await close();
    });

    it("relays the downstream's progress to the caller", async () => {
      const fakeClient: Partial<DownstreamSdkClient> = {
        callTool: async (_params: unknown, opts: RequestOptions) => {
          opts.onprogress?.({ progress: 1, total: 2, message: 'half' });
          opts.onprogress?.({ progress: 2, total: 2 });
          return { content: [{ type: 'text', text: 'done' }] };
        },
      };
      const deps: AggregateDeps = { ...stubDeps(fakeClient), serverNames: () => ['alpha'] };
      const { client, close } = await connectAggregate(deps);

      const seen: Progress[] = [];
      await client.callTool({ name: 'alpha__slow' }, { onprogress: (progress: Progress) => seen.push(progress) });
      await vi.waitFor(() => expect(seen).toHaveLength(2));
      await close();

      expect(seen).toEqual([
        { progress: 1, total: 2, message: 'half' },
        { progress: 2, total: 2 },
      ]);
    });

    it('namespaces the resource links in a tool result on the aggregate, so reading one routes back', async () => {
      let read: string | undefined;
      const fakeClient: Partial<DownstreamSdkClient> = {
        callTool: async () => ({
          content: [
            { type: 'text', text: 'wrote two notes' },
            { type: 'resource_link', uri: 'file:///a', name: 'a' },
            { type: 'resource', resource: { uri: 'file:///b', text: 'b' } },
          ],
        }),
        readResource: async (p: { uri: string }) => {
          read = p.uri;
          return { contents: [{ uri: p.uri, text: 'a' }] };
        },
      };
      const deps: AggregateDeps = { ...stubDeps(fakeClient), serverNames: () => ['alpha'] };
      const { client, close } = await connectAggregate(deps);

      const result = await client.callTool({ name: 'alpha__write' });
      expect(result.content).toEqual([
        { type: 'text', text: 'wrote two notes' },
        { type: 'resource_link', uri: 'alpha__file:///a', name: 'a' },
        { type: 'resource', resource: { uri: 'alpha__file:///b', text: 'b' } },
      ]);

      await client.readResource({ uri: 'alpha__file:///a' });
      await close();
      expect(read).toBe('file:///a');
    });

    it("leaves resource links alone on the per-server endpoint, whose URIs are the server's own", async () => {
      const fakeClient: Partial<DownstreamSdkClient> = {
        callTool: async () => ({ content: [{ type: 'resource_link', uri: 'file:///a', name: 'a' }] }),
      };
      const { client, close } = await connectProxy(stubDeps(fakeClient));

      const result = await client.callTool({ name: 'write' });
      await close();

      expect(result.content).toEqual([{ type: 'resource_link', uri: 'file:///a', name: 'a' }]);
    });
  });
}

describe('logging passthrough', () => {
  it('forwards logging/setLevel on the per-server endpoint', async () => {
    let level: string | undefined;
    const fakeClient: Partial<DownstreamSdkClient> = {
      setLoggingLevel: async (l) => {
        level = l;
        return {};
      },
    };
    const { client, close } = await connectProxy(stubDeps(fakeClient));

    await client.setLoggingLevel('debug');
    await close();

    expect(level).toBe('debug');
  });

  it('fans logging/setLevel out to every member on the aggregate', async () => {
    const levels: Record<string, string> = {};
    const deps: AggregateDeps = {
      ...stubDeps(null, {
        withClient: async (name, run) =>
          run(
            clientOf({
              setLoggingLevel: async (l) => {
                levels[name] = l;
                return {};
              },
            }),
          ),
      }),
      serverNames: () => ['alpha', 'beta'],
    };
    const { client, close } = await connectAggregate(deps);

    await client.setLoggingLevel('warning');
    await close();

    expect(levels).toEqual({ alpha: 'warning', beta: 'warning' });
  });
});

for (const [era, connectEra] of BOTH_ERAS) {
  describe(`capabilities, ${era} era`, () => {
    /**
     * Serves a direct proxy for `demo` advertising what a downstream declared.
     *
     * @param identity - What the downstream said at its last connect, narrowed as the router narrows it.
     * @returns The connected client, and a close.
     */
    const connectDirect = (identity: Partial<EndpointIdentity>) =>
      connect(
        endpointOf((server, session) => registerDirect(server, 'demo', stubDeps({}), session), identity),
        connectEra,
      );

    it("advertises the downstream's own declared surfaces on a 1:1 endpoint", async () => {
      const { client, close } = await connectDirect({
        capabilities: proxyCapabilities({ tools: { listChanged: true } }),
      });
      // A tools-only server behind the proxy is a tools-only endpoint in front of it.
      expect(client.getServerCapabilities()).toMatchObject({ tools: { listChanged: true } });
      expect(client.getServerCapabilities()?.resources).toBeUndefined();
      await close();
    });

    it('answers "no such method" for a surface the downstream does not have', async () => {
      const { client, close } = await connectDirect({ capabilities: { tools: {} } });
      // Not an empty list: that reads as a server which has resources and happens
      // to have none, which is a different and untrue answer.
      expect(client.getServerCapabilities()?.resources).toBeUndefined();
      await expect(client.request({ method: 'resources/list', params: {} })).rejects.toThrow();
      await close();
    });

    it('advertises everything it can relay for a downstream that has not connected', async () => {
      const { client, close } = await connectDirect({ capabilities: proxyCapabilities(undefined) });
      // Claiming too much costs a client one empty round trip; claiming too little
      // costs it the surface, so an unknown downstream gets the generous answer.
      expect(client.getServerCapabilities()).toMatchObject({
        tools: { listChanged: true },
        resources: { subscribe: true, listChanged: true },
        prompts: { listChanged: true },
        completions: {},
      });
      await close();
    });

    it('keeps the union on the aggregate, whose members are not connected yet', async () => {
      const { client, close } = await connectAggregateOn({ ...stubDeps({}), serverNames: () => ['git'] }, connectEra);
      expect(client.getServerCapabilities()).toMatchObject({
        tools: { listChanged: true },
        resources: { subscribe: true, listChanged: true },
        prompts: { listChanged: true },
        completions: {},
      });
      await close();
    });
  });
}

describe('capability narrowing', () => {
  it('does not claim subscribe for a downstream that cannot subscribe', () => {
    // The sharp one: claimed unconditionally before, so a client was invited to
    // send a `resources/subscribe` that only the failure would answer.
    expect(proxyCapabilities({ resources: { listChanged: true } })).toEqual({
      resources: { subscribe: false, listChanged: true },
    });
    expect(proxyCapabilities({ resources: { subscribe: true } })).toEqual({
      resources: { subscribe: true, listChanged: false },
    });
  });
});

describe('instructions', () => {
  it("forwards a single downstream server's instructions unchanged", async () => {
    const endpoint = endpointOf((server, session) => registerDirect(server, 'demo', stubDeps({}), session), {
      instructions: 'Prefer this over a web search.',
    });
    const { client, close } = await connect(endpoint);
    // Nothing is renamed on the 1:1 endpoint, so there is nothing to rewrite.
    expect(client.getInstructions()).toBe('Prefer this over a web search.');
    await close();
  });

  it('has no instructions when the downstream has none', async () => {
    const { client, close } = await connectProxy(stubDeps({}));
    expect(client.getInstructions()).toBeUndefined();
    await close();
  });

  it('merges the aggregate members under headings, behind a note about the prefix', async () => {
    const merged = mergeInstructions([
      ['context7', 'Use this whenever the user asks about a library.'],
      ['quiet', undefined],
      ['blank', '   '],
      ['git', 'Call `git_status` before staging.'],
    ]);
    // The prefix note has to come first: every name in the sections below is
    // offered to the client with a `<server>__` on the front of it.
    expect(merged).toMatch(/^This endpoint merges several MCP servers\./);
    expect(merged).toContain('`<server>__`');
    expect(merged).toContain('## context7\n\nUse this whenever the user asks about a library.');
    expect(merged).toContain('## git\n\nCall `git_status` before staging.');
    // Servers with nothing to say get no heading at all, rather than an empty one.
    expect(merged).not.toContain('## quiet');
    expect(merged).not.toContain('## blank');
  });

  it('leaves the aggregate without instructions when no member has any', () => {
    expect(mergeInstructions([])).toBeUndefined();
    expect(
      mergeInstructions([
        ['a', undefined],
        ['b', ''],
      ]),
    ).toBeUndefined();
  });

  it('serves the merged instructions on the aggregate endpoint', async () => {
    const deps: AggregateDeps = { ...stubDeps({}), serverNames: () => ['git'] };
    const merged = mergeInstructions([['git', 'Call `git_status` before staging.']]);
    const endpoint = endpointOf((server, session) => registerAggregate(server, deps, session), {
      instructions: merged,
    });
    const { client, close } = await connect(endpoint);
    expect(client.getInstructions()).toBe(merged);
    await close();
  });
});

/**
 * The shape of a tool that answers a list: a non-object `outputSchema` root, as the GitHub MCP server lists some.
 * `http/__tests__/app.test.ts` has its own copy.
 */
const LIST_SCHEMA = { type: 'array', items: { type: 'object', properties: { id: { type: 'number' } } } };
/** What it answers. */
const LISTED = [{ id: 1 }, { id: 2 }];

for (const [era, connectEra] of BOTH_ERAS) {
  describe(`a downstream tool with a non-object outputSchema, ${era} era`, () => {
    const fakeClient: Partial<DownstreamSdkClient> = {
      listTools: async () => ({
        tools: [{ name: 'issues', inputSchema: { type: 'object' }, outputSchema: LIST_SCHEMA }],
      }),
      callTool: async () => ({ content: [{ type: 'text', text: JSON.stringify(LISTED) }], structuredContent: LISTED }),
    };
    const isLegacy = era === ProtocolEra.Legacy;
    // A 2025 client is owed an object root (SEP-2106): the schema wrapped as `{ result }`, and the value with it.
    const listed = isLegacy
      ? { type: 'object', properties: { result: LIST_SCHEMA }, required: ['result'] }
      : LIST_SCHEMA;
    const answered = isLegacy ? { result: LISTED } : LISTED;

    it('is listed and answered in the shape the client can validate, on the aggregate', async () => {
      const { client, close } = await connectAggregateOn(
        { ...stubDeps(fakeClient), serverNames: () => ['github'] },
        connectEra,
      );

      const { tools } = await client.listTools();
      expect(tools[0]).toMatchObject({ name: 'github__issues', outputSchema: listed });
      const result = await client.callTool({ name: 'github__issues', arguments: {} });
      await close();

      expect(result.structuredContent).toEqual(answered);
    });

    it('is listed and answered in the shape the client can validate, on the 1:1 endpoint', async () => {
      const { client, close } = await connectProxyOn(stubDeps(fakeClient), connectEra);

      const { tools } = await client.listTools();
      expect(tools[0]).toMatchObject({ name: 'issues', outputSchema: listed });
      const result = await client.callTool({ name: 'issues', arguments: {} });
      await close();

      expect(result.structuredContent).toEqual(answered);
    });
  });
}
