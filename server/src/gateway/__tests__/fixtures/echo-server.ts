/**
 * A minimal stdio MCP server, spawned as a real child by the manager tests.
 *
 * Run directly by `process.execPath` — Node's type stripping handles the `.ts`,
 * which is the same thing `npm run dev:server` relies on. It reports its own pid, so
 * a test can tell one child from the one that replaced it, and the `clientInfo` it was
 * dialled with; it carries `instructions` so a test can follow those through the gateway.
 */
import { createMcpServer } from '@cubicecho/mcp-host';
import { serveStdio } from '@cubicecho/mcp-host/stdio';
import { ECHO_INSTRUCTIONS } from './echo-instructions.ts';

/** Where a 2026-07-28 request names the client that sent it, in the envelope the SDK lifts off its `_meta`. */
const CLIENT_INFO_KEY = 'io.modelcontextprotocol/clientInfo';

const factory = createMcpServer({
  name: 'echo',
  version: '1.0.0',
  instructions: ECHO_INSTRUCTIONS,
  register(server) {
    server.registerTool('pid', { description: 'Reports the server process pid.' }, () => ({
      content: [{ type: 'text', text: String(process.pid) }],
    }));

    server.registerTool('caller', { description: 'Reports the clientInfo this server was dialled with.' }, (ctx) => {
      // A 2025 client names itself once, at initialize; a 2026-07-28 one on every request.
      const envelope: Record<string, unknown> = ctx.mcpReq.envelope ?? {};
      const named = envelope[CLIENT_INFO_KEY] as { name?: string; version?: string } | undefined;
      const client = server.server.getClientVersion() ?? named;
      return { content: [{ type: 'text', text: `${client?.name} ${client?.version}` }] };
    });
  },
});

serveStdio(factory);
