import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createMcpHttpHandler, createMcpServer, LegacyServing } from '@cubicecho/mcp-host';
import { z } from 'zod';

/** A remote MCP server that keeps state per session, as a browser server does. */
export interface StatefulServer {
  /** Where the manager dials it. */
  url: string;
  /** The sessions open on it now. */
  openSessions: () => number;
  /** Stops listening. */
  close: () => Promise<void>;
}

/**
 * Reads a request's JSON body, so the server can refuse the 2026-07-28 probe before its handler sees the request.
 *
 * @param req - The request.
 * @returns The parsed body, or undefined for none.
 */
async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(chunk as Buffer);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
}

/**
 * Serves a 2025-only MCP server whose state lives in its session: `remember` stores a value, `recall` reads it back.
 *
 * @returns The server's URL, its open-session count, and a way to stop it.
 *
 * @remarks
 * 2025-only, as Playwright MCP is: the pool's 2026-07-28 probe is refused, so each downstream client gets a session of
 * its own, and two clients see two states.
 */
export async function serveStateful(): Promise<StatefulServer> {
  const handler = createMcpHttpHandler(
    createMcpServer({
      name: 'stateful',
      version: '1.0.0',
      register(server) {
        // `register` runs once per 2025 session, so this is the session's own.
        let remembered = 'nothing';
        server.registerTool(
          'remember',
          { description: 'Remembers a value.', inputSchema: z.object({ value: z.string() }) },
          ({ value }) => {
            remembered = value;
            return { content: [{ type: 'text', text: 'ok' }] };
          },
        );
        server.registerTool('recall', { description: 'Reads the remembered value.' }, () => ({
          content: [{ type: 'text', text: remembered }],
        }));
      },
    }),
    { legacy: LegacyServing.Sessions },
  );
  const httpServer = createServer(async (req, res) => {
    const body = await readJson(req);
    const method = (body as { method?: string } | undefined)?.method;
    if (method === 'server/discover') {
      res.writeHead(400, { 'content-type': 'application/json' }).end('{"error":"Server not initialized"}');
      return;
    }
    (req as typeof req & { body?: unknown }).body = body;
    await handler(req, res);
  });
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const { port } = httpServer.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    openSessions: () => handler.sessions.ids().length,
    close: async () => {
      await handler.close();
      httpServer.closeAllConnections();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    },
  };
}
