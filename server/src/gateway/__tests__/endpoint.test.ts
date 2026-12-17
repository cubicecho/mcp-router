import { type Client, connectLegacy, connectModern } from '@cubicecho/mcp-host/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { PROXY_CAPABILITIES } from '../capability.ts';
import { McpEndpoint } from '../endpoint.ts';
import { McpNotification } from '../mcp-method.ts';
import type { UpstreamSession } from '../upstream.ts';

/** How long a test waits for the client's GET stream, where a relayed notification goes. */
const STREAM_WAIT_MS = 5_000;

/** What a client asks a `subscriptions/listen` stream for. */
type ListenFilter = Parameters<Client['listen']>[0];

/** Every endpoint and client a test opened, closed after it. */
const open: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(open.splice(0).map((each) => each.close()));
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
