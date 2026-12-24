import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { HttpStatus } from '@mcp-router/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HttpError } from '../../core/errors.ts';
import type { ExecFileFn, InstallerDeps } from '../installer.ts';
import {
  buildPypiTransport,
  buildServerConfig,
  deriveServerName,
  installDirFor,
  resolveBinEntry,
  uninstall,
} from '../installer.ts';

describe('resolveBinEntry', () => {
  it('uses a string bin directly', () => {
    expect(resolveBinEntry('@scope/pkg', 'dist/cli.js')).toBe('dist/cli.js');
  });

  it('prefers the object entry matching the package basename', () => {
    expect(resolveBinEntry('@scope/my-tool', { other: 'a.js', 'my-tool': 'b.js' })).toBe('b.js');
  });

  it('falls back to the first object entry', () => {
    expect(resolveBinEntry('pkg', { alpha: 'a.js', beta: 'b.js' })).toBe('a.js');
  });

  it('throws a friendly error when there is no bin', () => {
    expect(() => resolveBinEntry('pkg', undefined)).toThrow(/no "bin" entry/);
    expect(() => resolveBinEntry('pkg', {})).toThrow(HttpError);
  });
});

describe('deriveServerName', () => {
  it('derives from scoped npm packages', () => {
    expect(deriveServerName('@modelcontextprotocol/server-everything')).toBe('server-everything');
  });

  it('takes the part after the last slash and sanitizes it', () => {
    expect(deriveServerName('io.github.owner/My_Repo')).toBe('my_repo');
    expect(deriveServerName('io.github.owner/--Weird  Name--')).toBe('weird-name--');
  });

  it('throws when nothing valid remains', () => {
    expect(() => deriveServerName('///')).toThrow(HttpError);
  });
});

describe('buildPypiTransport', () => {
  it('runs the package via uvx', () => {
    expect(buildPypiTransport('mcp-server-fetch', undefined)).toEqual({
      type: 'stdio',
      command: 'uvx',
      args: ['mcp-server-fetch'],
    });
  });

  it('pins the version with uv @version shorthand', () => {
    expect(buildPypiTransport('mcp-server-time', '1.4.0')).toEqual({
      type: 'stdio',
      command: 'uvx',
      args: ['mcp-server-time@1.4.0'],
    });
  });
});

describe('buildServerConfig', () => {
  let dataDir: string;
  let execCalls: string[][];
  let deps: InstallerDeps;

  /** execFile mock that fakes `npm install` by writing the installed package.json. */
  const fakeExec =
    (packageName: string, packageJson: Record<string, unknown>): ExecFileFn =>
    async (command, args) => {
      execCalls.push([command, ...args]);
      const prefixIndex = args.indexOf('--prefix') + 1;
      const packageDir = path.join(args[prefixIndex] as string, 'node_modules', ...packageName.split('/'));
      await mkdir(packageDir, { recursive: true });
      await writeFile(path.join(packageDir, 'package.json'), JSON.stringify(packageJson));
      return { stdout: '', stderr: '' };
    };

  beforeEach(async () => {
    dataDir = await mkdtemp(path.join(tmpdir(), 'mcp-router-installer-'));
    execCalls = [];
    deps = { dataDir };
  });

  afterEach(async () => {
    await rm(dataDir, { recursive: true, force: true });
  });

  it('installs an npm source and derives the stdio transport from the bin field', async () => {
    deps.execFileImpl = fakeExec('@scope/echo-server', {
      name: '@scope/echo-server',
      bin: { 'echo-server': 'dist/cli.js' },
    });
    const config = await buildServerConfig(
      { source: { type: 'npm', package: '@scope/echo-server', version: '1.2.3' }, env: { KEY: 'v' }, enabled: true },
      deps,
    );
    expect(execCalls).toEqual([
      [
        'npm',
        'install',
        '--prefix',
        installDirFor(dataDir, 'echo-server'),
        '@scope/echo-server@1.2.3',
        '--no-audit',
        '--no-fund',
      ],
    ]);
    expect(config.name).toBe('echo-server');
    expect(config.transport).toEqual({
      type: 'stdio',
      command: 'node',
      args: [
        path.join(installDirFor(dataDir, 'echo-server'), 'node_modules', '@scope', 'echo-server', 'dist', 'cli.js'),
      ],
    });
    expect(config.env).toEqual({ KEY: 'v' });
  });

  it('defaults the version to latest and honors an explicit name', async () => {
    deps.execFileImpl = fakeExec('tool', { bin: 'cli.js' });
    const config = await buildServerConfig(
      { name: 'mytool', source: { type: 'npm', package: 'tool' }, env: {}, enabled: true },
      deps,
    );
    expect(execCalls[0]).toContain('tool@latest');
    expect(config.name).toBe('mytool');
  });

  it('builds a pypi source into a uvx transport without shelling out to npm', async () => {
    const config = await buildServerConfig(
      { source: { type: 'pypi', package: 'mcp-server-fetch', version: '1.2.3' }, env: { KEY: 'v' }, enabled: true },
      deps,
    );
    expect(execCalls).toEqual([]); // no npm install
    expect(config.name).toBe('mcp-server-fetch');
    expect(config.source).toEqual({ type: 'pypi', package: 'mcp-server-fetch', version: '1.2.3' });
    expect(config.transport).toEqual({ type: 'stdio', command: 'uvx', args: ['mcp-server-fetch@1.2.3'] });
    expect(config.env).toEqual({ KEY: 'v' });
  });

  it('requires name and transport for remote sources', async () => {
    await expect(buildServerConfig({ source: { type: 'remote' }, env: {}, enabled: true }, deps)).rejects.toThrow(
      /"name" is required/,
    );
    await expect(
      buildServerConfig({ name: 'r', source: { type: 'remote' }, env: {}, enabled: true }, deps),
    ).rejects.toThrow(/"transport" is required/);
    const config = await buildServerConfig(
      {
        name: 'r',
        source: { type: 'remote' },
        transport: { type: 'streamable-http', url: 'https://r.example/mcp', headers: {} },
        env: {},
        enabled: true,
      },
      deps,
    );
    expect(config.name).toBe('r');
  });

  it('surfaces npm install failures with stderr detail', async () => {
    deps.execFileImpl = async () => {
      const err = new Error('exit 1') as Error & { stderr: string };
      err.stderr = 'npm ERR! 404 Not Found';
      throw err;
    };
    await expect(
      buildServerConfig({ source: { type: 'npm', package: 'missing-pkg' }, env: {}, enabled: true }, deps),
    ).rejects.toMatchObject({
      status: HttpStatus.InternalServerError,
      detail: expect.stringContaining('404 Not Found'),
    });
  });

  it('reports an npm install that was killed for running too long as a 504', async () => {
    deps.execFileImpl = async () => {
      throw Object.assign(new Error('Command failed'), { killed: true });
    };
    await expect(
      buildServerConfig({ source: { type: 'npm', package: 'slow-pkg' }, env: {}, enabled: true }, deps),
    ).rejects.toMatchObject({
      status: HttpStatus.GatewayTimeout,
      message: expect.stringContaining('did not finish within'),
    });
  });

  it('gives npm install a time limit', async () => {
    const timeouts: number[] = [];
    const install = fakeExec('tool', { bin: 'cli.js' });
    deps.execFileImpl = (command, args, options) => {
      timeouts.push(options.timeout);
      return install(command, args, options);
    };
    await buildServerConfig({ source: { type: 'npm', package: 'tool' }, env: {}, enabled: true }, deps);
    expect(timeouts).toEqual([300_000]);
  });

  it('uninstall removes the install dir', async () => {
    deps.execFileImpl = fakeExec('tool', { bin: 'cli.js' });
    await buildServerConfig({ source: { type: 'npm', package: 'tool' }, env: {}, enabled: true }, deps);
    await uninstall(dataDir, 'tool');
    const { existsSync } = await import('node:fs');
    expect(existsSync(installDirFor(dataDir, 'tool'))).toBe(false);
  });
});
