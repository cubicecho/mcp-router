import { type Advertisement, type AdvertiseOptions, advertise } from '@cubicecho/mcp-discovery/mdns';
import { errorMessage } from '@cubicecho/server-kit/graphql';

/** What the announcer needs from the router. */
export interface AnnouncerDeps {
  /** Whether to announce at all; read on every `sync`, so it can follow a live setting. */
  isWanted: () => boolean;
  /** Every door to announce; read on every `sync`, so an added or removed server or workspace follows. */
  doors: () => AdvertiseOptions[];
  /** Told when a door's announcement starts or stops, and why one could not start. */
  log: (message: string) => void;
  /**
   * Starts one announcement; replaced in tests.
   *
   * @defaultValue `advertise`
   */
  start?: (options: AdvertiseOptions) => Promise<Advertisement>;
}

/** Keeps one mDNS announcement per door in step with the router's config. */
export interface Announcer {
  /** Starts, stops or restarts announcements to match `isWanted()` and `doors()` as they are when this call runs. */
  sync: () => Promise<void>;
  /** Stops every announcement; call on shutdown, so browsers drop the doors at once. */
  close: () => Promise<void>;
}

/** An announcement that is out, and what it announced. */
interface Running {
  /** `options` as JSON, to tell when a door's path, port or headers changed. */
  fingerprint: string;
  advertisement: Advertisement;
}

/**
 * An announcer that announces nothing until the first `sync`.
 *
 * @param deps - The setting, the doors, the log and optionally the announcer of one door.
 * @returns The announcer.
 *
 * @remarks
 * Calls run one after another, so a quick on-off-on never announces a door twice. A door that could not be announced
 * (its name is taken, multicast is blocked) is logged, and the next `sync` tries it again.
 */
export function createAnnouncer(deps: AnnouncerDeps): Announcer {
  const start = deps.start ?? ((options) => advertise(options));
  const running = new Map<string, Running>();
  let queue: Promise<void> = Promise.resolve();

  const stopOne = async (name: string): Promise<void> => {
    const current = running.get(name);
    if (current === undefined) {
      return;
    }
    running.delete(name);
    await current.advertisement.stop();
    deps.log(`stopped advertising "${name}"`);
  };

  const startOne = async (options: AdvertiseOptions, fingerprint: string): Promise<void> => {
    try {
      const advertisement = await start({ ...options, onError: (error) => deps.log(error.message) });
      running.set(options.name, { fingerprint, advertisement });
      deps.log(`advertising "${options.name}" at ${options.path} on port ${options.port}`);
    } catch (error) {
      deps.log(`could not advertise "${options.name}": ${errorMessage(error)}`);
    }
  };

  const apply = async (): Promise<void> => {
    const wanted = deps.isWanted() ? deps.doors() : [];
    const fingerprints = new Map(wanted.map((door) => [door.name, JSON.stringify(door)]));
    const stale = [...running].filter(([name, { fingerprint }]) => fingerprints.get(name) !== fingerprint);
    await Promise.all(stale.map(([name]) => stopOne(name)));
    const missing = wanted.filter((door) => running.has(door.name) === false);
    await Promise.all(missing.map((door) => startOne(door, JSON.stringify(door))));
  };

  const stopAll = async (): Promise<void> => {
    await Promise.all([...running.keys()].map(stopOne));
  };

  const enqueue = (step: () => Promise<void>): Promise<void> => {
    queue = queue.then(step, step);
    return queue;
  };

  return { sync: () => enqueue(apply), close: () => enqueue(stopAll) };
}
