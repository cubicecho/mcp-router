import type { AdvertiseOptions } from '@cubicecho/mcp-discovery/mdns';
import { describe, expect, it, vi } from 'vitest';
import { createAnnouncer } from '../announcer.ts';

const AGGREGATE: AdvertiseOptions = { name: 'MCP Router on box', port: 3000, path: '/mcp', requiredHeaders: [] };
const SKILLS: AdvertiseOptions = { ...AGGREGATE, name: 'MCP Router on box: skills', path: '/mcp/skills' };

/**
 * An announcer over a fake network, with the setting and doors under the test's control.
 *
 * @returns The announcer, its state, and which doors are announced now.
 */
function setup() {
  const state = { wanted: true, doors: [AGGREGATE, SKILLS], failing: new Set<string>() };
  const live = new Map<string, AdvertiseOptions>();
  const start = vi.fn(async (options: AdvertiseOptions) => {
    if (state.failing.has(options.name)) {
      throw new Error('name taken');
    }
    const { onError: _onError, ...announced } = options;
    live.set(options.name, announced);
    return { stop: async () => void live.delete(options.name) };
  });
  const log = vi.fn();
  const announcer = createAnnouncer({ isWanted: () => state.wanted, doors: () => state.doors, log, start });
  return { announcer, state, live, start, log };
}

describe('createAnnouncer', () => {
  it('announces every door while wanted, and stops them all when not', async () => {
    const { announcer, state, live, start } = setup();
    await announcer.sync();
    await announcer.sync();
    expect([...live.keys()]).toEqual([AGGREGATE.name, SKILLS.name]);
    expect(start).toHaveBeenCalledTimes(2);
    state.wanted = false;
    await announcer.sync();
    expect(live.size).toBe(0);
  });

  it('follows a door that goes, comes or changes', async () => {
    const { announcer, state, live } = setup();
    await announcer.sync();
    const notes = { ...AGGREGATE, name: 'MCP Router on box: notes', path: '/mcp/notes' };
    state.doors = [{ ...AGGREGATE, requiredHeaders: ['Authorization'] }, notes];
    await announcer.sync();
    expect([...live.values()]).toEqual(expect.arrayContaining(state.doors));
    expect(live.size).toBe(2);
  });

  it('logs a door it could not announce, and tries it again on the next sync', async () => {
    const { announcer, state, live, log } = setup();
    state.failing.add(SKILLS.name);
    await announcer.sync();
    expect(log).toHaveBeenCalledWith(`could not advertise "${SKILLS.name}": name taken`);
    state.failing.clear();
    await announcer.sync();
    expect(live.has(SKILLS.name)).toBe(true);
  });

  it('stops every announcement on close', async () => {
    const { announcer, live } = setup();
    await announcer.sync();
    await announcer.close();
    expect(live.size).toBe(0);
  });
});
