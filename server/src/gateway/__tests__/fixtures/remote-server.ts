import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';

/** A stateless streamable-HTTP MCP server running in the test's own process. */
export interface RemoteServer {
  /** Where the manager dials it. */
  url: string;
  /** Stops listening. */
  close: () => Promise<void>;
}

/**
 * Serves an MCP server over stateless streamable HTTP on a free local port.
 *
 * @param define - Registers the server's tools, resources and prompts; run once per request on a fresh server.
 * @param [instructions] - What the server tells a client at initialize.
 * @returns The server's URL and a way to stop it.
 *
 * @remarks
 * In-process rather than a spawned child, so each test says in a few lines which surfaces the server has.
 */
export async function serveRemote(define: (server: McpServer) => void, instructions?: string): Promise<RemoteServer> {
  const httpServer = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(chunk as Buffer);
    }
    const body: unknown = chunks.length > 0 ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
    const server = new McpServer({ name: 'remote', version: '1.0.0' }, { instructions });
    define(server);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => void server.close());
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  });
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const { port } = httpServer.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    close: () => new Promise<void>((resolve) => httpServer.close(() => resolve())),
  };
}
