import type { AddressInfo } from 'node:net';
import { ErrorCode, HttpStatus } from '@mcp-router/shared';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js';
import express from 'express';
import { afterEach, describe, expect, it, type Mock, vi } from 'vitest';
import { SessionRegistry } from '../session-registry.ts';

const SESSION_HEADER = 'mcp-session-id';
const IDLE_TIMEOUT_MS = 60_000;

/** A registry on a local port, and what it was handed. */
interface Endpoint {
  url: string;
  /** How many proxy servers the registry has built. */
  built: () => number;
  /** Called once per session that has closed. */
  unwired: Mock<() => void>;
  /** How many GET streams have closed, counted before the registry hears of it. */
  streamsClosed: () => number;
  close: () => Promise<void>;
}

/**
 * Serves one session registry at a local URL, as the /mcp routes do.
 *
 * @param maxSessions - The session cap.
 * @returns The endpoint; call `close` when done.
 */
async function serve(maxSessions = 10): Promise<Endpoint> {
  const registry = new SessionRegistry(() => ({ sessionIdleTimeoutMs: IDLE_TIMEOUT_MS, maxSessions }));
  let built = 0;
  let streamsClosed = 0;
  const unwired = vi.fn<() => void>();
  const app = express();
  app.use(express.json());
  app.all('/mcp', async (req, res) => {
    if (req.method === 'GET') {
      res.on('close', () => {
        streamsClosed += 1;
      });
    }
    if (await registry.resume(req, res)) {
      return;
    }
    await registry.start(
      req,
      res,
      () => {
        built += 1;
        return new Server({ name: 'test', version: '1.0.0' }, { capabilities: {} });
      },
      () => unwired,
    );
  });
  const listener = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => listener.once('listening', () => resolve()));
  const { port } = listener.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    built: () => built,
    unwired,
    streamsClosed: () => streamsClosed,
    close: () => {
      listener.closeAllConnections();
      return new Promise<void>((resolve) => listener.close(() => resolve()));
    },
  };
}

/**
 * Posts one JSON-RPC message.
 *
 * @param url - The endpoint.
 * @param body - The message.
 * @param [sessionId] - The session to resume.
 * @returns The response.
 */
function post(url: string, body: unknown, sessionId?: string): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': LATEST_PROTOCOL_VERSION,
      ...(sessionId ? { [SESSION_HEADER]: sessionId } : {}),
    },
    body: JSON.stringify(body),
  });
}

/**
 * Starts a session.
 *
 * @param url - The endpoint.
 * @returns The new session's id.
 */
async function initialize(url: string): Promise<string> {
  const response = await post(url, {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'test', version: '1' } },
  });
  expect(response.status).toBe(HttpStatus.Ok);
  const id = response.headers.get(SESSION_HEADER);
  expect(id).toBeTruthy();
  await response.text();
  return id ?? '';
}

/**
 * Pings on a session.
 *
 * @param url - The endpoint.
 * @param sessionId - The session.
 * @returns The response's status.
 */
async function ping(url: string, sessionId: string): Promise<number> {
  const response = await post(url, { jsonrpc: '2.0', id: 2, method: 'ping' }, sessionId);
  await response.text();
  return response.status;
}

/**
 * Moves the clock forward.
 *
 * @param ms - How far.
 */
function advance(ms: number): void {
  vi.setSystemTime(Date.now() + ms);
}

let endpoint: Endpoint | undefined;

afterEach(async () => {
  vi.useRealTimers();
  await endpoint?.close();
  endpoint = undefined;
});

describe('SessionRegistry', () => {
  it('refuses a request without a session that is not an initialize, building nothing', async () => {
    endpoint = await serve();

    const response = await post(endpoint.url, { jsonrpc: '2.0', id: 1, method: 'ping' });

    expect(response.status).toBe(HttpStatus.BadRequest);
    expect(await response.json()).toMatchObject({ code: ErrorCode.BadUserInput });
    expect(endpoint.built()).toBe(0);
  });

  it('answers 404 for a session id it does not hold', async () => {
    endpoint = await serve();

    const response = await post(endpoint.url, { jsonrpc: '2.0', id: 1, method: 'ping' }, 'nope');

    expect(response.status).toBe(HttpStatus.NotFound);
    expect(await response.json()).toMatchObject({ code: ErrorCode.NotFound, error: expect.stringContaining('"nope"') });
  });

  it('resumes a later request onto the session the initialize started', async () => {
    endpoint = await serve();
    const id = await initialize(endpoint.url);

    expect(await ping(endpoint.url, id)).toBe(HttpStatus.Ok);
    expect(endpoint.built()).toBe(1);
  });

  it('reclaims a session idle past the TTL, closing it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    endpoint = await serve();
    const id = await initialize(endpoint.url);

    advance(IDLE_TIMEOUT_MS + 1);

    expect(await ping(endpoint.url, id)).toBe(HttpStatus.NotFound);
    expect(endpoint.unwired).toHaveBeenCalledTimes(1);
  });

  it('keeps a session holding a GET stream past the TTL, and counts idleness from when the stream closed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const current = await serve();
    endpoint = current;
    const id = await initialize(current.url);
    const other = await initialize(current.url);
    const held = new AbortController();
    const stream = await fetch(current.url, {
      headers: { accept: 'text/event-stream', [SESSION_HEADER]: id, 'mcp-protocol-version': LATEST_PROTOCOL_VERSION },
      signal: held.signal,
    });
    expect(stream.status).toBe(HttpStatus.Ok);

    advance(IDLE_TIMEOUT_MS + 1);
    expect(await ping(current.url, other)).toBe(HttpStatus.NotFound);
    held.abort();
    await vi.waitFor(() => expect(current.streamsClosed()).toBe(1));

    expect(await ping(current.url, id)).toBe(HttpStatus.Ok);
    advance(IDLE_TIMEOUT_MS + 1);
    expect(await ping(current.url, id)).toBe(HttpStatus.NotFound);
  });

  it('evicts the least recently active session to make room past the cap', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    endpoint = await serve(2);
    const first = await initialize(endpoint.url);
    advance(1);
    const second = await initialize(endpoint.url);
    advance(1);
    expect(await ping(endpoint.url, first)).toBe(HttpStatus.Ok);
    advance(1);

    const third = await initialize(endpoint.url);

    expect(await ping(endpoint.url, second)).toBe(HttpStatus.NotFound);
    expect(await ping(endpoint.url, first)).toBe(HttpStatus.Ok);
    expect(await ping(endpoint.url, third)).toBe(HttpStatus.Ok);
  });
});
