import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createMcpHttpHandler, createMcpServer, type McpServer } from '@cubicecho/mcp-host';

/** A streamable-HTTP MCP server running in the test's own process. */
export interface RemoteServer {
  /** Where the manager dials it. */
  url: string;
  /** Stops listening. */
  close: () => Promise<void>;
}

/**
 * Serves an MCP server over streamable HTTP on a free local port, on both eras (2025 statelessly).
 *
 * @param define - Registers the server's tools, resources and prompts; run once per request on a fresh server.
 * @param [instructions] - What the server tells a client at initialize.
 * @returns The server's URL and a way to stop it.
 *
 * @remarks
 * In-process rather than a spawned child, so each test says in a few lines which surfaces the server has.
 */
export async function serveRemote(define: (server: McpServer) => void, instructions?: string): Promise<RemoteServer> {
  const handler = createMcpHttpHandler(
    createMcpServer({ name: 'remote', version: '1.0.0', instructions, register: (server) => define(server) }),
  );
  const httpServer = createServer((req, res) => void handler(req, res));
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const { port } = httpServer.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    close: async () => {
      await handler.close();
      httpServer.closeAllConnections();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    },
  };
}
