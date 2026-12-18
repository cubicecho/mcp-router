import { LEGACY_PROTOCOL_VERSIONS } from '@cubicecho/mcp-host';
import { type Client, connectLegacy, connectModern } from '@cubicecho/mcp-host/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PROXY_CAPABILITIES } from '../capability.ts';
import { McpEndpoint } from '../endpoint.ts';
import { McpNotification } from '../mcp-method.ts';
import type { UpstreamSession } from '../upstream.ts';

// Only a 2025 session has a GET stream to wait for, so the resource-update cases built on these helpers run on that era
// alone. A 2026-07-28 client hears a resource update through `subscriptions/listen`, covered under `McpEndpoint.relay`.

const URL_OF_ENDPOINT = 'http://router.test/mcp';
const PROTOCOL_VERSION = newestLegacyVersion();
const RESOURCE_URI = 'file:///watched.txt';
/** Long enough for a push sent at once to have been sent and dropped. */
const SETTLE_MS = 50;
/** How long a test reads the GET stream for the update before calling it lost. */
const READ_MS = 1_000;

/** How long a test waits for the client's GET stream, where a relayed notification goes. */
const STREAM_WAIT_MS = 5_000;

/** What a client asks a `subscriptions/listen` stream for. */
type ListenFilter = Parameters<Client['listen']>[0];

/** Every endpoint and client a test opened, closed after it. */
const open: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(open.splice(0).map((each) => each.close()));
  vi.restoreAllMocks();
});

/**
 * Opens an endpoint that serves no handlers.
 *
 * @param [onSession] - Told each 2025 session the endpoint starts.
 * @returns The endpoint.
 */
function openEndpoint(onSession?: (session: UpstreamSession) => void): McpEndpoint {
  const endpoint = new McpEndpoint({
    identify: () => ({ name: 'test', capabilities: PROXY_CAPABILITIES }),
    register: (_server, session) => {
      if (session) {
        onSession?.(session);
      }
    },
    settings: () => ({ sessionIdleTimeoutMs: 60_000, maxSessions: 100 }),
  });
  open.push(endpoint);
  return endpoint;
}

/**
 * Connects a 2025 client to an endpoint that serves no handlers, and waits until it holds its GET stream.
 *
 * @returns The endpoint and the connected client.
 */
async function connectedSession(): Promise<{ endpoint: McpEndpoint; client: Client }> {
  const sessions: UpstreamSession[] = [];
  const endpoint = openEndpoint((session) => sessions.push(session));
  const client = await connectLegacy(endpoint);
  open.push(client);
  await sessions[0]?.waitForStream(STREAM_WAIT_MS);
  return { endpoint, client };
}

/**
 * Connects a modern-era client to an endpoint that serves no handlers, and opens its `subscriptions/listen` stream.
 *
 * @param filter - What the stream asks to hear.
 * @returns The endpoint and the listening client.
 */
async function listeningClient(filter: ListenFilter): Promise<{ endpoint: McpEndpoint; client: Client }> {
  const endpoint = openEndpoint();
  const client = await connectModern(endpoint);
  open.push(client);
  await client.listen(filter);
  return { endpoint, client };
}

/**
 * The 2025 revision these sessions speak.
 *
 * @returns The newest one mcp-host lists.
 */
function newestLegacyVersion(): string {
  const [newest] = LEGACY_PROTOCOL_VERSIONS;
  if (newest === undefined) {
    throw new Error('mcp-host lists no 2025 protocol version');
  }
  return newest;
}

/**
 * Builds an endpoint that serves an empty proxy.
 *
 * @returns The endpoint; closed after the test.
 */
function endpointOf(): McpEndpoint {
  const endpoint = new McpEndpoint({
    identify: () => ({ name: 'test', capabilities: PROXY_CAPABILITIES }),
    register: () => {},
    settings: () => ({ sessionIdleTimeoutMs: 60_000, maxSessions: 100 }),
  });
  open.push(endpoint);
  return endpoint;
}

/**
 * The headers a 2025 client sends on a session's requests.
 *
 * @param [id] - The session, once there is one.
 * @returns The headers.
 */
function headersOf(id?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    'mcp-protocol-version': PROTOCOL_VERSION,
  };
  return id === undefined ? headers : { ...headers, 'mcp-session-id': id };
}

/**
 * Opens a 2025 session and finishes its handshake, without opening its GET stream.
 *
 * @param endpoint - The endpoint.
 * @returns The session id.
 */
async function startSession(endpoint: McpEndpoint): Promise<string> {
  const init = await endpoint.fetch(
    new Request(URL_OF_ENDPOINT, {
      method: 'POST',
      headers: headersOf(),
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' } },
      }),
    }),
  );
  await init.text();
  const id = init.headers.get('mcp-session-id');
  if (!id) {
    throw new Error(`initialize was answered ${init.status} with no session id`);
  }
  const initialized = await endpoint.fetch(
    new Request(URL_OF_ENDPOINT, {
      method: 'POST',
      headers: headersOf(id),
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    }),
  );
  await initialized.text();
  return id;
}

/**
 * Opens a session's GET stream and reads it until `text` arrives or the time runs out.
 *
 * @param endpoint - The endpoint.
 * @param id - The session.
 * @param text - What to wait for.
 * @param [onOpen] - Runs once the GET response is in hand, which is when mcp-host counts the stream as held.
 * @returns Whether it arrived; the stream is closed either way.
 */
async function streamCarries(
  endpoint: McpEndpoint,
  id: string,
  text: string,
  onOpen: () => void = () => {},
): Promise<boolean> {
  const stop = new AbortController();
  const deadline = setTimeout(() => stop.abort(), READ_MS);
  try {
    const res = await endpoint.fetch(
      new Request(URL_OF_ENDPOINT, {
        method: 'GET',
        headers: { accept: 'text/event-stream', 'mcp-protocol-version': PROTOCOL_VERSION, 'mcp-session-id': id },
        signal: stop.signal,
      }),
    );
    onOpen();
    const reader = res.body?.getReader();
    if (!reader) {
      return false;
    }
    stop.signal.addEventListener('abort', () => void reader.cancel().catch(() => {}));
    const decoder = new TextDecoder();
    let received = '';
    while (!received.includes(text)) {
      const { done, value } = await reader.read();
      if (done) {
        return false;
      }
      received += decoder.decode(value, { stream: true });
    }
    return true;
  } catch (cause) {
    if (stop.signal.aborted) {
      return false;
    }
    throw cause;
  } finally {
    clearTimeout(deadline);
    stop.abort();
  }
}

describe('McpEndpoint.relay', () => {
  it.each([
    McpNotification.ToolsListChanged,
    McpNotification.PromptsListChanged,
    McpNotification.ResourcesListChanged,
  ] as const)('reaches a 2025 session with %s', async (method) => {
    const { endpoint, client } = await connectedSession();
    const heard = new Promise<string>((resolve) => {
      client.setNotificationHandler(method, (notification) => resolve(notification.method));
    });

    endpoint.relay({ method });

    await expect(heard).resolves.toBe(method);
  });

  it('reaches a 2025 session with a resource update, uri and all', async () => {
    const { endpoint, client } = await connectedSession();
    const heard = new Promise<string>((resolve) => {
      client.setNotificationHandler(McpNotification.ResourcesUpdated, (notification) =>
        resolve(notification.params.uri),
      );
    });

    endpoint.relay({ method: McpNotification.ResourcesUpdated, params: { uri: 'file:///notes.md' } });

    await expect(heard).resolves.toBe('file:///notes.md');
  });

  it('reaches a 2025 session with a log line', async () => {
    const { endpoint, client } = await connectedSession();
    const heard = new Promise<unknown>((resolve) => {
      client.setNotificationHandler(McpNotification.Message, (notification) => resolve(notification.params.data));
    });

    endpoint.relay({ method: McpNotification.Message, params: { level: 'info', data: 'indexing done' } });

    await expect(heard).resolves.toBe('indexing done');
  });

  it.each([
    { method: McpNotification.ToolsListChanged, filter: { toolsListChanged: true } },
    { method: McpNotification.PromptsListChanged, filter: { promptsListChanged: true } },
    { method: McpNotification.ResourcesListChanged, filter: { resourcesListChanged: true } },
  ] as const)('reaches a modern listen stream with $method', async ({ method, filter }) => {
    const { endpoint, client } = await listeningClient(filter);
    const heard = new Promise<string>((resolve) => {
      client.setNotificationHandler(method, (notification) => resolve(notification.method));
    });

    endpoint.relay({ method });

    await expect(heard).resolves.toBe(method);
  });

  it('reaches a modern listen stream with an update of a resource it asked for, uri and all', async () => {
    const { endpoint, client } = await listeningClient({ resourceSubscriptions: ['file:///notes.md'] });
    const heard = new Promise<string>((resolve) => {
      client.setNotificationHandler(McpNotification.ResourcesUpdated, (notification) =>
        resolve(notification.params.uri),
      );
    });

    endpoint.relay({ method: McpNotification.ResourcesUpdated, params: { uri: 'file:///notes.md' } });

    await expect(heard).resolves.toBe('file:///notes.md');
  });
});

describe('a resource update relayed to a 2025 session', () => {
  it('reaches a session that opens its GET stream after the update was relayed', async () => {
    const endpoint = endpointOf();
    const id = await startSession(endpoint);

    endpoint.relay({ method: McpNotification.ResourcesUpdated, params: { uri: RESOURCE_URI } });
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));

    expect(await streamCarries(endpoint, id, RESOURCE_URI)).toBe(true);
  });

  it('reaches a session that already holds its GET stream', async () => {
    const endpoint = endpointOf();
    const id = await startSession(endpoint);

    const relayOnceHeld = () =>
      endpoint.relay({ method: McpNotification.ResourcesUpdated, params: { uri: RESOURCE_URI } });

    expect(await streamCarries(endpoint, id, RESOURCE_URI, relayOnceHeld)).toBe(true);
  });

  it('is dropped quietly for a session that closes while the update waits for its stream', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const endpoint = endpointOf();
    const id = await startSession(endpoint);

    endpoint.relay({ method: McpNotification.ResourcesUpdated, params: { uri: RESOURCE_URI } });
    const closed = await endpoint.fetch(new Request(URL_OF_ENDPOINT, { method: 'DELETE', headers: headersOf(id) }));
    await closed.text();
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));

    expect(closed.ok).toBe(true);
    expect(warn).not.toHaveBeenCalled();
  });
});
