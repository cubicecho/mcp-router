import type { Client } from '@modelcontextprotocol/client';
import { describe, expect, it, vi } from 'vitest';
import { GATEWAY_DEFAULTS } from '../../core/defaults.ts';
import { listEveryTool } from '../paged-lists.ts';
import { withListRequests } from './fixtures/fake-downstream.ts';

/** A client whose tools come in pages, each asked for by the cursor before it. */
function pagedClient(nextCursorOf: (cursor: string | undefined) => string | undefined) {
  const listTools = vi.fn(async (params?: { cursor?: string }) => ({
    tools: [{ name: `tool-${params?.cursor ?? 'first'}`, inputSchema: { type: 'object' as const } }],
    nextCursor: nextCursorOf(params?.cursor),
  }));
  return { client: withListRequests({ listTools }) as Client, listTools };
}

describe('listing every page', () => {
  it('sends the params with every page', async () => {
    const { client, listTools } = pagedClient((cursor) => (cursor === undefined ? 'second' : undefined));
    const _meta = { 'com.example/k': 1 };

    const tools = await listEveryTool(client, { _meta });

    expect(tools.map((tool) => tool.name)).toEqual(['tool-first', 'tool-second']);
    expect(listTools.mock.calls).toEqual([[{ _meta, cursor: undefined }], [{ _meta, cursor: 'second' }]]);
  });

  it('refuses a server that pages in a circle', async () => {
    const { client } = pagedClient(() => 'again');
    await expect(listEveryTool(client, {})).rejects.toThrow('repeated the tools/list cursor "again"');
  });

  it('refuses a server that never stops paging', async () => {
    const { client, listTools } = pagedClient((cursor) => String(Number(cursor ?? 0) + 1));
    await expect(listEveryTool(client, {})).rejects.toThrow('pages of tools/list');
    expect(listTools).toHaveBeenCalledTimes(GATEWAY_DEFAULTS.maxListPages);
  });
});
