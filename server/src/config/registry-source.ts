// Server files written while the router could install from an MCP registry carry a source type it no longer has.
import { type ServerSource, SourceType } from '@mcp-router/shared';
import { isRecord } from '../core/is-record.ts';

/** The `type` of a source that names an MCP registry entry. */
const REGISTRY_SOURCE_TYPE = 'registry' as const;
/**
 * An npm package's name, in the path of the bin the router runs with `node`. A name never starts with a dot, as
 * `.bin` does.
 */
const NPM_BIN_PATH = /\/node_modules\/(?<name>(?:@[^/]+\/)?[^/@.][^/@]*)\//;
/** What the router passes to `uvx`: a PyPI package, pinned with `@<version>` or not. */
const UVX_SPEC = /^(?<name>[A-Za-z0-9][A-Za-z0-9._-]*)(?:@(?<version>[^@]+))?$/;

/**
 * Reads what a server runs from its transport.
 *
 * @param transport - The server file's `transport`, not yet validated.
 * @param version - The version recorded with the registry entry, used for an npm package.
 * @returns The npm or PyPI package, or a remote source when it runs neither the way the router installs them.
 */
function sourceFromTransport(transport: unknown, version: unknown): ServerSource {
  const { command, args } = isRecord(transport) ? transport : {};
  const firstArg = Array.isArray(args) ? args[0] : undefined;
  if (typeof firstArg !== 'string') {
    return { type: SourceType.Remote };
  }
  const npmPackage = command === 'node' ? firstArg.match(NPM_BIN_PATH)?.groups?.name : undefined;
  if (npmPackage !== undefined) {
    return { type: SourceType.Npm, package: npmPackage, ...(typeof version === 'string' ? { version } : {}) };
  }
  const pypi = command === 'uvx' ? firstArg.match(UVX_SPEC)?.groups : undefined;
  if (pypi?.name !== undefined) {
    return { type: SourceType.Pypi, package: pypi.name, ...(pypi.version ? { version: pypi.version } : {}) };
  }
  return { type: SourceType.Remote };
}

/**
 * Rewrites the source of a server installed from an MCP registry as what was installed. The `convert_registry_sources`
 * migration does the same for stored rows.
 *
 * @param server - A server file's parsed JSON, not yet validated.
 * @returns A copy with the new `source`, or the value as it was when its source is not a registry.
 */
export function convertRegistrySource(server: unknown): unknown {
  const source = isRecord(server) ? server.source : undefined;
  const isFromRegistry = isRecord(server) && isRecord(source) && source.type === REGISTRY_SOURCE_TYPE;
  if (!isFromRegistry) {
    return server;
  }
  return { ...server, source: sourceFromTransport(server.transport, source.version) };
}
