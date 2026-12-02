import { readFileSync } from 'node:fs';
import { isRecord } from './is-record.ts';

/** What the router reports when its package.json gives no version. */
const UNKNOWN_VERSION = '0.0.0';

/**
 * Reads the released version from the root package.json.
 *
 * @returns The version, or `0.0.0` when the file is missing, unreadable or has none.
 *
 * @remarks
 * semantic-release bumps that file at release time and the Dockerfile copies it into the runtime image. The server runs
 * from its sources, so the file is three levels up from this module (`server/src/core/version.ts`).
 */
function readVersion(): string {
  try {
    const pkgUrl = new URL('../../../package.json', import.meta.url);
    const pkg: unknown = JSON.parse(readFileSync(pkgUrl, 'utf8'));
    return isRecord(pkg) && typeof pkg.version === 'string' ? pkg.version : UNKNOWN_VERSION;
  } catch {
    return UNKNOWN_VERSION;
  }
}

/** Version reported in RouterStatus and MCP server info, read once at load. */
export const SERVER_VERSION = readVersion();
