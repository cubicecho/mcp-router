import type { Client } from '@modelcontextprotocol/client';

/** The list methods agent-mcp-pool's `listAll*` helpers send through `client.request`, by the fake method that answers. */
const LIST_METHODS: Readonly<Record<string, 'listTools' | 'listPrompts' | 'listResources' | 'listResourceTemplates'>> =
  {
    'tools/list': 'listTools',
    'prompts/list': 'listPrompts',
    'resources/list': 'listResources',
    'resources/templates/list': 'listResourceTemplates',
  };

/**
 * Gives a stub a `request` that sends the list methods to the stub's own `listTools`, `listPrompts`, ...
 *
 * @param stub - The methods a test answers, typed as the real (SDK v2) downstream client's.
 * @returns The stub with `request` added, unless it brings its own.
 *
 * @remarks
 * agent-mcp-pool 5 pages a list with `client.request({ method, params })` rather than `client.listTools(params)`, so a
 * stub that answers `listTools` alone would never be asked. A method the stub doesn't answer throws, as an unconnected
 * client would.
 */
export function withListRequests(stub: Partial<Client>): Partial<Client> {
  const request = (async ({ method, params }: { method: string; params?: Record<string, unknown> }) => {
    const name = LIST_METHODS[method];
    const answer = name === undefined ? undefined : stub[name];
    if (answer === undefined) {
      throw new Error(`The fake downstream does not answer ${method}.`);
    }
    return (answer as (params?: Record<string, unknown>) => Promise<unknown>).call(stub, params);
  }) as Client['request'];
  return { request, ...stub };
}
