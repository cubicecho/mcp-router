import type { LanServer, ServerWatchHandlers } from '@cubicecho/mcp-discovery/mdns';
import type { ServerConfig } from '@mcp-router/shared';
import { describe, expect, it, vi } from 'vitest';
import { createLanServers } from '../lan-servers.ts';
import { lanServer } from './test-lan.ts';

/** A remote server config. */
function remote(name: string, url: string, discovered?: ServerConfig['discovered']): ServerConfig {
  return {
    name,
    enabled: true,
    source: { type: 'remote' },
    transport: { type: 'streamable-http', url, headers: {} },
    env: {},
    envMeta: {},
    isolation: 'shared',
    forwardCaller: true,
    forwardHeaders: [],
    ...(discovered ? { discovered } : {}),
  };
}

/**
 * A LAN watch over a fake network, with the settings and configs under the test's control.
 *
 * @param [ownPort] - The port the router advertises; unset checks only its instance name.
 * @returns The watch, its state, and ways to announce and withdraw servers.
 */
function setup(ownPort?: number) {
  const state = { wanted: true, servers: [] as ServerConfig[], dismissed: [] as string[] };
  let handlers: ServerWatchHandlers | undefined;
  const stop = vi.fn(async () => undefined);
  const watch = vi.fn(async (given: ServerWatchHandlers) => {
    handlers = given;
    return { stop };
  });
  const onMoved = vi.fn(async () => undefined);
  const lan = createLanServers({
    isWanted: () => state.wanted,
    ownInstanceNames: () => ['MCP Router on box', 'MCP Router on box: skills'],
    ...(ownPort === undefined ? {} : { ownPort: () => ownPort }),
    servers: () => state.servers,
    dismissed: () => state.dismissed,
    onMoved,
    log: () => undefined,
    watch,
  });
  const announce = (server: LanServer) => handlers?.onUp(server);
  const leave = (server: LanServer) => handlers?.onDown?.(server);
  return { lan, state, watch, stop, onMoved, announce, leave };
}

const skills = lanServer('MCP Skills on nas', {
  requiredHeaders: ['Authorization'],
  serverInfo: { name: 'skills', version: '1.0.0', title: 'Skills' },
});

describe('createLanServers', () => {
  it('offers a found server with a free local name and the headers left to fill in', async () => {
    const { lan, announce } = setup();
    await lan.sync();
    announce(skills);
    expect(lan.list()).toEqual([
      {
        key: 'MCP Skills on nas',
        name: 'skills',
        title: 'Skills',
        version: '1.0.0',
        host: 'nas.local',
        url: 'http://192.168.1.20:3000/mcp',
        requiredHeaders: ['Authorization'],
        needsCredentials: false,
        suggestedName: 'skills',
        state: 'available',
      },
    ]);
  });

  it('offers a server that wants credentials before saying what it is, by its instance name', async () => {
    const { lan, announce } = setup();
    await lan.sync();
    announce(lanServer('Notes on desk', { serverInfo: null }));
    expect(lan.list()).toEqual([
      {
        key: 'Notes on desk',
        host: 'nas.local',
        url: 'http://192.168.1.20:3000/mcp',
        requiredHeaders: [],
        needsCredentials: true,
        suggestedName: 'notes-on-desk',
        state: 'available',
      },
    ]);
  });

  it('never offers itself or another router', async () => {
    const { lan, announce } = setup();
    await lan.sync();
    announce(lanServer('MCP Router on box: skills', { address: '10.0.0.1' }));
    announce(lanServer('MCP Router on other', { address: '10.0.0.2', serverInfo: null }));
    announce(lanServer('Renamed', { address: '10.0.0.3', serverInfo: { name: 'mcp-router', version: '1' } }));
    announce(
      lanServer('Its server', { address: '10.0.0.4', serverInfo: { name: 'mcp-router/context7', version: '1' } }),
    );
    expect(lan.list()).toEqual([]);
  });

  it('never offers itself under another name: this machine, announcing on its port', async () => {
    const { lan, announce } = setup(3000);
    await lan.sync();
    announce(lanServer('Renamed router', { address: '127.0.0.1' }));
    announce(skills);
    expect(lan.list().map(({ key }) => key)).toEqual(['MCP Skills on nas']);
  });

  it('shows a server as added when a config came from it, or already points at its URL', async () => {
    const { lan, state, announce } = setup();
    await lan.sync();
    announce(skills);
    state.servers = [remote('my-skills', 'http://192.168.1.20:3000/mcp/')];
    expect(lan.list()[0]).toMatchObject({ state: 'added', serverName: 'my-skills' });
    state.servers = [remote('found', 'http://elsewhere/mcp', { key: skills.key })];
    expect(lan.list()[0]).toMatchObject({ state: 'added', serverName: 'found' });
  });

  it('suggests a name that is not taken', async () => {
    const { lan, state, announce } = setup();
    await lan.sync();
    announce(skills);
    state.servers = [remote('skills', 'http://other/mcp'), remote('skills-2', 'http://other2/mcp')];
    expect(lan.list()[0]?.suggestedName).toBe('skills-3');
  });

  it('shows a dismissed server as dismissed, and forgets one that left', async () => {
    const { lan, state, announce, leave } = setup();
    await lan.sync();
    announce(skills);
    state.dismissed = [skills.key];
    expect(lan.list()[0]?.state).toBe('dismissed');
    leave(skills);
    expect(lan.list()).toEqual([]);
  });

  it('points an added server at its new URL when it moves', async () => {
    const { lan, state, announce, onMoved } = setup();
    await lan.sync();
    const config = remote('skills', 'http://192.168.1.20:3000/mcp', { key: skills.key });
    state.servers = [config];
    announce({ ...skills, connection: { url: 'http://192.168.1.99:3000/mcp', requiredHeaders: [] } });
    expect(onMoved).toHaveBeenCalledWith(config, 'http://192.168.1.99:3000/mcp');
  });

  it('never moves a link saved from a Server Card, which one host could share among several servers', async () => {
    const { lan, state, announce, onMoved } = setup();
    await lan.sync();
    const legacy = { key: skills.key, legacyCard: true } as const;
    const notes = remote('notes', 'http://192.168.1.20:3000/notes/mcp', legacy);
    const todo = remote('todo', 'http://192.168.1.20:3000/todo/mcp', legacy);
    state.servers = [notes, todo];
    announce(skills);
    expect(onMoved).not.toHaveBeenCalled();
    expect(lan.list()[0]).toMatchObject({ state: 'available' });
    state.servers = [notes, todo, remote('skills', skills.connection.url, legacy)];
    expect(lan.list()[0]).toMatchObject({ state: 'added', serverName: 'skills' });
  });

  it('leaves a query the user added to a found server alone', async () => {
    const { lan, state, announce, onMoved } = setup();
    await lan.sync();
    const url = 'http://192.168.1.20:3000/mcp?team=a';
    state.servers = [remote('skills', url, { key: skills.key })];
    announce(skills);
    expect(onMoved).not.toHaveBeenCalled();
  });

  it('watches only while the setting is on', async () => {
    const { lan, state, watch, stop, announce } = setup();
    state.wanted = false;
    await lan.sync();
    expect(watch).not.toHaveBeenCalled();
    state.wanted = true;
    await lan.sync();
    await lan.sync();
    expect(watch).toHaveBeenCalledTimes(1);
    announce(skills);
    state.wanted = false;
    await lan.sync();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(lan.list()).toEqual([]);
  });
});
