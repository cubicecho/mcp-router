// What a server installed from an MCP registry becomes. The import and the migration are both tested against these.

/** One stored server and the source it should end up with. */
export interface RegistrySourceCase {
  what: string;
  source: Record<string, unknown>;
  transport: Record<string, unknown>;
  expected: Record<string, unknown>;
}

const FROM_REGISTRY = { type: 'registry', registry: 'official', serverName: 'io.github.owner/repo' };
const FROM_REGISTRY_AT_VERSION = { ...FROM_REGISTRY, version: '1.2.3' };

/**
 * Builds a stdio transport as it is stored.
 *
 * @param command - The executable.
 * @param args - Its arguments.
 * @returns The transport.
 */
function stdio(command: string, ...args: string[]): Record<string, unknown> {
  return { type: 'stdio', command, args };
}

export const REGISTRY_SOURCE_CASES: RegistrySourceCase[] = [
  {
    what: 'an npm package at a version',
    source: FROM_REGISTRY_AT_VERSION,
    transport: stdio('node', '/data/servers/echo/node_modules/echo-mcp/dist/index.js', '--flag'),
    expected: { type: 'npm', package: 'echo-mcp', version: '1.2.3' },
  },
  {
    what: 'an npm package with no version recorded',
    source: FROM_REGISTRY,
    transport: stdio('node', '/data/servers/echo/node_modules/echo-mcp/index.js'),
    expected: { type: 'npm', package: 'echo-mcp' },
  },
  {
    what: 'a scoped npm package',
    source: FROM_REGISTRY_AT_VERSION,
    transport: stdio('node', '/data/servers/fs/node_modules/@scope/server-fs/dist/index.js'),
    expected: { type: 'npm', package: '@scope/server-fs', version: '1.2.3' },
  },
  {
    what: 'a command linked in node_modules/.bin, which does not name its package',
    source: FROM_REGISTRY_AT_VERSION,
    transport: stdio('node', '/data/servers/github/node_modules/.bin/github-mcp-server'),
    expected: { type: 'remote' },
  },
  {
    what: 'a pinned PyPI package, whose version is the one it runs',
    source: FROM_REGISTRY,
    transport: stdio('uvx', 'mcp-server-time@2.0.0', '--utc'),
    expected: { type: 'pypi', package: 'mcp-server-time', version: '2.0.0' },
  },
  {
    what: 'an unpinned PyPI package',
    source: FROM_REGISTRY_AT_VERSION,
    transport: stdio('uvx', 'mcp-server-time'),
    expected: { type: 'pypi', package: 'mcp-server-time' },
  },
  {
    what: 'a remote',
    source: FROM_REGISTRY_AT_VERSION,
    transport: { type: 'streamable-http', url: 'https://mcp.example.com/mcp', headers: { 'X-Key': 'secret' } },
    expected: { type: 'remote' },
  },
  {
    what: 'a command edited by hand',
    source: FROM_REGISTRY,
    transport: stdio('node', '/opt/my-server.js'),
    expected: { type: 'remote' },
  },
  {
    what: 'uvx with options',
    source: FROM_REGISTRY,
    transport: stdio('uvx', '--from', 'mcp-server-time', 'time'),
    expected: { type: 'remote' },
  },
  {
    what: 'a command with no arguments',
    source: FROM_REGISTRY,
    transport: stdio('uvx'),
    expected: { type: 'remote' },
  },
  {
    what: 'a server that came from npm already',
    source: { type: 'npm', package: 'other-mcp', version: '4.5.6' },
    transport: stdio('node', '/data/servers/echo/node_modules/echo-mcp/index.js'),
    expected: { type: 'npm', package: 'other-mcp', version: '4.5.6' },
  },
];
