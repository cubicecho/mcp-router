import { execFile } from 'node:child_process';
import { mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { errorMessage } from '@cubicecho/server-kit/graphql';
import {
  type InstallRequest,
  MS_PER_SECOND,
  type ServerConfig,
  type ServerTransport,
  SourceType,
  serverConfigSchema,
  serverNameSchema,
  suggestServerName,
  TRANSPORT_STDIO,
} from '@mcp-router/shared';
import { INSTALL_DEFAULTS } from '../core/defaults.ts';
import { httpBadInput, httpInternal, httpUpstreamTimeout } from '../core/errors.ts';
import { isRecord } from '../core/is-record.ts';
import { applyOAuthClient } from '../oauth/service.ts';

/** `child_process.execFile` as a promise; no shell is involved. */
const execFileAsync = promisify(execFile);

/** Runs a command with an argument array; `options.timeout` is in ms. */
export type ExecFileFn = (
  command: string,
  args: string[],
  options: { timeout: number },
) => Promise<{ stdout: string; stderr: string }>;

/** What an install needs from the rest of the router. */
export interface InstallerDeps {
  /** The data directory; npm packages are installed under its `servers` folder. */
  dataDir: string;
  /** Injection point for tests; child_process.execFile (never a shell) when absent. */
  execFileImpl?: ExecFileFn;
}

/**
 * Names the directory a server's npm package is installed into.
 *
 * @param dataDir - The data directory.
 * @param name - The server's local name.
 * @returns `<dataDir>/servers/<name>`.
 */
export function installDirFor(dataDir: string, name: string): string {
  return path.join(dataDir, 'servers', name);
}

/**
 * Remove a server's npm install prefix (no-op when nothing was installed).
 *
 * @param dataDir - The data directory.
 * @param name - The server's local name.
 */
export async function uninstall(dataDir: string, name: string): Promise<void> {
  await rm(installDirFor(dataDir, name), { recursive: true, force: true });
}

/**
 * Derive a valid local server name from a package name.
 *
 * @param raw - The package's name.
 * @returns The derived name.
 * @throws A 400 when nothing valid can be derived.
 */
export function deriveServerName(raw: string): string {
  const result = serverNameSchema.safeParse(suggestServerName(raw));
  const isInvalid = result.success === false;
  if (isInvalid) {
    throw httpBadInput(`Cannot derive a valid server name from "${raw}"; provide "name" explicitly`);
  }
  return result.data;
}

/**
 * Decides the local name an install gets: the one asked for, else one derived from where it comes from.
 *
 * @param request.name - The name asked for; used as is when given.
 * @param request.source - Where the server comes from; a package source has a name to derive from.
 * @returns The name.
 * @throws A 400 for an unnamed remote server, which has nothing to derive one from.
 */
export function resolveServerName({ name, source }: Pick<InstallRequest, 'name' | 'source'>): string {
  if (name !== undefined) {
    return name;
  }
  const isPackage = source.type === SourceType.Npm || source.type === SourceType.Pypi;
  if (isPackage) {
    return deriveServerName(source.package);
  }
  throw httpBadInput('A "name" is required when installing a remote server');
}

/**
 * Resolve the bin entry of an installed package.json.
 *
 * @param packageName - The package's name; its part after the last '/' picks among several bins.
 * @param bin - The `bin` field as read: a string is used directly; of an object, the matching entry or the first.
 * @returns The bin's path, relative to the package.
 * @throws A 500 when there is no usable entry.
 */
export function resolveBinEntry(packageName: string, bin: unknown): string {
  const isOneBin = typeof bin === 'string' && bin.length > 0;
  if (isOneBin) {
    return bin;
  }
  if (isRecord(bin)) {
    const entries = Object.entries(bin).filter((entry): entry is [string, string] => typeof entry[1] === 'string');
    const basename = packageName.split('/').pop() ?? packageName;
    const match = entries.find(([key]) => key === basename) ?? entries[0];
    if (match) {
      return match[1];
    }
  }
  throw httpInternal(`Package "${packageName}" has no "bin" entry; cannot derive a stdio command`);
}

/**
 * npm-install a package into the server's install dir and derive its stdio transport from the bin field.
 *
 * @param deps - Supplies the data directory and the command runner.
 * @param serverName - The server's local name, which names the install dir.
 * @param packageName - The npm package, scope included.
 * @param version - The version or tag; undefined installs `latest`.
 * @returns A transport that runs the bin with `node`.
 * @throws A 504 when npm times out, and a 500 when it fails or the package has no readable package.json or bin.
 */
async function installNpmPackage(
  deps: InstallerDeps,
  serverName: string,
  packageName: string,
  version: string | undefined,
): Promise<ServerTransport> {
  const dir = installDirFor(deps.dataDir, serverName);
  await mkdir(dir, { recursive: true });
  const exec = deps.execFileImpl ?? execFileAsync;
  const spec = `${packageName}@${version ?? 'latest'}`;
  try {
    await exec('npm', ['install', '--prefix', dir, spec, '--no-audit', '--no-fund'], {
      timeout: INSTALL_DEFAULTS.npmTimeoutSeconds * MS_PER_SECOND,
    });
  } catch (cause) {
    // execFile kills the child when its timeout passes, and says so with `killed`.
    const timedOut = isRecord(cause) && cause.killed === true;
    if (timedOut) {
      throw httpUpstreamTimeout(
        `npm install of "${spec}" did not finish within ${INSTALL_DEFAULTS.npmTimeoutSeconds} s`,
        undefined,
        {
          cause,
        },
      );
    }
    const stderr = isRecord(cause) && typeof cause.stderr === 'string' ? cause.stderr : undefined;
    throw httpInternal(
      `npm install of "${spec}" failed`,
      stderr?.slice(-INSTALL_DEFAULTS.stderrTailChars) ?? errorMessage(cause),
      { cause },
    );
  }
  const packageDir = path.join(dir, 'node_modules', ...packageName.split('/'));
  let packageJson: unknown;
  try {
    packageJson = JSON.parse(await readFile(path.join(packageDir, 'package.json'), 'utf8'));
  } catch (cause) {
    throw httpInternal(`Installed package "${packageName}" has no readable package.json`, errorMessage(cause), {
      cause,
    });
  }
  const binPath = path.resolve(
    packageDir,
    resolveBinEntry(packageName, isRecord(packageJson) ? packageJson.bin : undefined),
  );
  return { type: TRANSPORT_STDIO, command: 'node', args: [binPath] };
}

/**
 * Build a stdio transport that runs a PyPI package via `uvx`.
 *
 * @param packageName - The distribution name, assumed to be its console-script name too.
 * @param version - Pins the version with uv's `<name>@<version>` shorthand; undefined or empty leaves it unpinned.
 * @returns The transport.
 *
 * @remarks
 * uv resolves, caches and executes on spawn, so there is no install step or install dir.
 */
export function buildPypiTransport(packageName: string, version: string | undefined): ServerTransport {
  const spec = version ? `${packageName}@${version}` : packageName;
  return { type: TRANSPORT_STDIO, command: 'uvx', args: [spec] };
}

/**
 * Builds the transport of the server an install asks for, installing an npm package as needed.
 *
 * @param request - The install request; a remote source takes its `transport` from here.
 * @param name - The server's local name.
 * @param deps - The data directory, and what runs npm.
 * @returns The transport.
 * @throws A 400 for a remote source with no transport.
 */
async function installedTransport(
  request: InstallRequest,
  name: string,
  deps: InstallerDeps,
): Promise<ServerTransport> {
  const { source } = request;
  switch (source.type) {
    case SourceType.Npm:
      return installNpmPackage(deps, name, source.package, source.version);
    case SourceType.Pypi:
      return buildPypiTransport(source.package, source.version);
    case SourceType.Remote:
      if (!request.transport) {
        throw httpBadInput('A "transport" is required when installing a remote server');
      }
      return request.transport;
  }
}

/**
 * Build a full ServerConfig from an InstallRequest, installing npm packages as needed.
 *
 * @param request - The validated install request.
 * @param deps - The data directory, and what runs npm.
 * @returns The validated config. Nothing is saved; an npm package is already on disk by then.
 */
export async function buildServerConfig(request: InstallRequest, deps: InstallerDeps): Promise<ServerConfig> {
  const name = resolveServerName(request);
  return serverConfigSchema.parse({
    name,
    enabled: request.enabled,
    source: request.source,
    env: request.env,
    envMeta: {},
    transport: await installedTransport(request, name, deps),
  });
}

/**
 * Builds the config an install records: the server itself, its pre-registered sign-in client and where on the
 * network it was found.
 *
 * @param request - The validated install request.
 * @param deps - The data directory, and what runs npm.
 * @returns The config to save. Nothing is saved; an npm package is already on disk by then.
 */
export async function buildInstalledConfig(request: InstallRequest, deps: InstallerDeps): Promise<ServerConfig> {
  const built = await buildServerConfig(request, deps);
  const signedIn: ServerConfig = request.oauthClient
    ? { ...built, oauth: applyOAuthClient(built.oauth, request.oauthClient) }
    : built;
  return request.discovered ? { ...signedIn, discovered: request.discovered } : signedIn;
}
