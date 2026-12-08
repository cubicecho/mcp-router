/**
 * A stdio MCP server for what a proxy relays beyond the request itself: progress, resource links, subscriptions, log
 * lines, and questions put back to the caller.
 *
 * Spawned as a real child, like `echo-server.ts`. It reports which URIs its one connection is subscribed to, which is
 * the only way a test can see what the router forwarded and what it kept back. Pinned to the 2025 era: subscriptions,
 * log lines and questions mid-call are that era's, and a 2026-07-28 server has none of them to relay.
 */
import { createMcpServer, ProtocolEra } from '@cubicecho/mcp-host';
import { StdioServerTransport } from '@cubicecho/mcp-host/stdio';

const NOTE_URI = 'relay://note';

const subscribed = new Set<string>();

const factory = createMcpServer({
  name: 'relay',
  version: '1.0.0',
  capabilities: { resources: { subscribe: true }, logging: {} },
  register(server) {
    server.registerTool('progress', { description: 'Reports two steps of progress, then finishes.' }, async (ctx) => {
      const progressToken = ctx.mcpReq._meta?.progressToken;
      if (progressToken !== undefined) {
        for (const progress of [1, 2]) {
          await ctx.mcpReq.notify({ method: 'notifications/progress', params: { progressToken, progress, total: 2 } });
        }
        // Lets the last notice leave in a write of its own. @modelcontextprotocol/client 2.4 dispatches a notification
        // a microtask late but settles a response at once, so a result read in the same chunk unhooks the progress
        // handler first and the notice is dropped by the router's own downstream client, before the router sees it.
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return { content: [{ type: 'text', text: 'done' }] };
    });

    server.registerTool('link', { description: 'Links to the note.' }, () => ({
      content: [{ type: 'resource_link', uri: NOTE_URI, name: 'note' }],
    }));

    server.registerTool('subscriptions', { description: 'Lists the URIs this connection is subscribed to.' }, () => ({
      content: [{ type: 'text', text: JSON.stringify([...subscribed].sort()) }],
    }));

    server.registerTool('log', { description: 'Logs one line, then finishes.' }, async () => {
      await server.server.sendLoggingMessage({ level: 'info', data: 'working' });
      return { content: [{ type: 'text', text: 'logged' }] };
    });

    server.registerTool(
      'ask',
      { description: 'Asks the caller for a name and answers with what came back.' },
      async () => {
        const answer = await server.server.elicitInput({
          message: 'Who is asking?',
          requestedSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
        });
        return { content: [{ type: 'text', text: JSON.stringify(answer) }] };
      },
    );

    server.registerResource('note', NOTE_URI, {}, async (uri) => ({ contents: [{ uri: uri.href, text: 'hello' }] }));

    server.server.setRequestHandler('resources/subscribe', async (req) => {
      subscribed.add(req.params.uri);
      return {};
    });
    server.server.setRequestHandler('resources/unsubscribe', async (req) => {
      subscribed.delete(req.params.uri);
      return {};
    });
  },
});

await (await factory({ era: ProtocolEra.Legacy })).connect(new StdioServerTransport());
