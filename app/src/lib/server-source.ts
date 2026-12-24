import { type ServerSource, SourceType } from '@mcp-router/shared';

/**
 * Describes a server's install source in one line.
 *
 * @param source - Where the server was installed from.
 * @returns E.g. `npm: pkg@latest` or `pypi: pkg@2.0`; `manual` for a remote.
 */
export function formatSource(source: ServerSource): string {
  switch (source.type) {
    case SourceType.Npm:
      return `npm: ${source.package}@${source.version ?? 'latest'}`;
    case SourceType.Pypi:
      return `pypi: ${source.package}@${source.version ?? 'latest'}`;
    case SourceType.Remote:
      return 'manual';
  }
}
