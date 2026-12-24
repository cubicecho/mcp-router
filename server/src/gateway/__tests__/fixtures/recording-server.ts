import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  createMcpHttpHandler,
  createMcpServer,
  type McpServer,
  ProtocolEra,
  ResourceTemplate,
} from '@cubicecho/mcp-host';
import { z } from 'zod';

/** One JSON-RPC request as it reached the server. */
export interface ReceivedRequest {
  method: string;
  params: Record<string, unknown> & { _meta?: Record<string, unknown> };
}

/** A remote MCP server that keeps every request it is sent. */
export interface RecordingServer {
  /** Where the manager dials it. */
  url: string;
  /** The requests received for a method, oldest first. */
  received: (method: string) => ReceivedRequest[];
  /** Stops listening. */
  close: () => Promise<void>;
}

/** How long the server says its answers may be cached, in ms: longer than any test. */
const CACHEABLE_MS = 60_000;

/** Reads a request's JSON body; undefined for none. */
async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(chunk as Buffer);
  }
  return chunks.length === 0 ? undefined : JSON.parse(Buffer.concat(chunks).toString());
}

/** Registers one of everything a request can reach. Reads are cacheable. */
function registerSurfaces(server: McpServer): void {
  server.registerTool('echo', { description: 'Answers ok.' }, () => ({ content: [{ type: 'text', text: 'ok' }] }));
  server.registerResource('note', 'note://one', { cacheHint: { ttlMs: CACHEABLE_MS } }, (uri) => ({
    contents: [{ uri: uri.href, text: 'a note' }],
  }));
  server.registerResource(
    'notes',
    new ResourceTemplate('note://{id}', { list: undefined, complete: { id: () => ['one'] } }),
    {},
    (uri) => ({
      contents: [{ uri: uri.href, text: 'a note' }],
    }),
  );
  server.registerPrompt('greet', { argsSchema: z.object({ who: z.string() }) }, ({ who }) => ({
    messages: [{ role: 'user', content: { type: 'text', text: `Greet ${who}` } }],
  }));
}

/**
 * Serves an MCP server that records what it is sent, on one era.
 *
 * @param era - The era the router reaches it on; a 2025 one refuses the 2026-07-28 probe.
 * @returns The server's URL, what it received, and a way to stop it.
 */
export async function serveRecording(era: ProtocolEra): Promise<RecordingServer> {
  const requests: ReceivedRequest[] = [];
  const handler = createMcpHttpHandler(
    createMcpServer({ name: 'recording', version: '1.0.0', register: registerSurfaces }),
  );
  const httpServer = createServer(async (req, res) => {
    const body = (await readJson(req)) as { method?: string; params?: ReceivedRequest['params'] } | undefined;
    const isRefusedProbe = era === ProtocolEra.Legacy && body?.method === 'server/discover';
    if (isRefusedProbe) {
      res.writeHead(400, { 'content-type': 'application/json' }).end('{"error":"Server not initialized"}');
      return;
    }
    if (body?.method !== undefined) {
      requests.push({ method: body.method, params: body.params ?? {} });
    }
    await handler(Object.assign(req, { body }), res);
  });
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const { port } = httpServer.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    received: (method) => requests.filter((request) => request.method === method),
    close: async () => {
      await handler.close();
      httpServer.closeAllConnections();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    },
  };
}
