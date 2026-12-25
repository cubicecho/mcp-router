import type { ListedPrompt, ListedResource, ListedResourceTemplate, ListedTool } from '@cubicecho/agent-mcp-pool';
import { GATEWAY_DEFAULTS } from '../core/defaults.ts';
import type { DownstreamClient } from './downstream.ts';
import { McpMethod } from './mcp-method.ts';

// agent-mcp-pool's `listAll*` walks, for a list request that carries `_meta`, which those take no parameter for.

/** What every page of a walk is asked with, beside its cursor. */
export interface ListParams {
  _meta?: Record<string, unknown>;
}

/** One page of a list. */
interface Page<T> {
  items: T[];
  nextCursor?: string;
}

/**
 * Walks a paginated list to its end.
 *
 * @typeParam T - The listed item.
 * @param method - The list's method, for the errors.
 * @param readPage - Asks for the page at a cursor; undefined asks for the first.
 * @returns Every page's items, in the order the server sent them.
 * @throws If the server repeats a cursor.
 * @throws If the server sends more pages than `GATEWAY_DEFAULTS.maxListPages`.
 *
 * @remarks
 * Either would page for ever, and a cut-off list reads as a whole one.
 */
async function drain<T>(method: string, readPage: (cursor: string | undefined) => Promise<Page<T>>): Promise<T[]> {
  const items: T[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await readPage(cursor);
    items.push(...page.items);
    cursor = page.nextCursor;
    if (cursor) {
      if (seen.has(cursor)) {
        throw new Error(`the server repeated the ${method} cursor "${cursor}"`);
      }
      seen.add(cursor);
      const isEndless = seen.size >= GATEWAY_DEFAULTS.maxListPages;
      if (isEndless) {
        throw new Error(`the server sent more than ${GATEWAY_DEFAULTS.maxListPages} pages of ${method}`);
      }
    }
  } while (cursor);
  return items;
}

/**
 * Lists every tool a server offers.
 *
 * @param client - The connected client.
 * @param params - Sent with every page.
 * @returns The tools of every page.
 */
export function listEveryTool(client: DownstreamClient, params: ListParams): Promise<ListedTool[]> {
  const method = McpMethod.ToolsList;
  return drain(method, async (cursor) => {
    const { tools, nextCursor } = await client.request({ method, params: { ...params, cursor } });
    return { items: tools, nextCursor };
  });
}

/**
 * Lists every resource a server offers.
 *
 * @param client - The connected client.
 * @param params - Sent with every page.
 * @returns The resources of every page.
 */
export function listEveryResource(client: DownstreamClient, params: ListParams): Promise<ListedResource[]> {
  const method = McpMethod.ResourcesList;
  return drain(method, async (cursor) => {
    const { resources, nextCursor } = await client.request({ method, params: { ...params, cursor } });
    return { items: resources, nextCursor };
  });
}

/**
 * Lists every resource template a server offers.
 *
 * @param client - The connected client.
 * @param params - Sent with every page.
 * @returns The templates of every page.
 */
export function listEveryResourceTemplate(
  client: DownstreamClient,
  params: ListParams,
): Promise<ListedResourceTemplate[]> {
  const method = McpMethod.ResourceTemplatesList;
  return drain(method, async (cursor) => {
    const { resourceTemplates, nextCursor } = await client.request({ method, params: { ...params, cursor } });
    return { items: resourceTemplates, nextCursor };
  });
}

/**
 * Lists every prompt a server offers.
 *
 * @param client - The connected client.
 * @param params - Sent with every page.
 * @returns The prompts of every page.
 */
export function listEveryPrompt(client: DownstreamClient, params: ListParams): Promise<ListedPrompt[]> {
  const method = McpMethod.PromptsList;
  return drain(method, async (cursor) => {
    const { prompts, nextCursor } = await client.request({ method, params: { ...params, cursor } });
    return { items: prompts, nextCursor };
  });
}
