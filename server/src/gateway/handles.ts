import { randomBytes } from 'node:crypto';
import { ISOLATION_DEFAULTS, type IsolationSettings } from '@mcp-router/shared';
import type { InstanceKey } from './instance-key.ts';

/** What every handle starts with, so a model and a log can tell one apart from other ids. */
const HANDLE_PREFIX = 'ses_';
/** Random bytes in a handle: a handle is a bearer for an instance, so it is a secret, never a guessable id. */
const HANDLE_BYTES = 24;
/** What separates a handle's base instance key from the handle in its own key. */
const HANDLE_KEY_SEPARATOR = ':h:';

/** A handle the ledger refused, with what the model should be told to do about it. */
export class HandleError extends Error {
  /** Marks the error so its message is answered to the model as a tool error. */
  override readonly name = 'HandleError';
}

/** One open handle. */
interface OpenHandle {
  /** The instance the handle was opened on: a server's own, or a workspace member's. */
  base: InstanceKey;
  /** Who opened it (`requestCaller`); nobody else may use it. */
  owner: string;
  /** Fires after the idle timeout; restarted on every use. */
  timer: NodeJS.Timeout;
}

/**
 * Builds the key a handle's own instance runs under.
 *
 * @param base - The instance the handle was opened on.
 * @param handle - The handle.
 * @returns `<base>:h:<handle>`; it contains ':', so it is never taken for a base server's key.
 */
export function handleInstanceKey(base: InstanceKey, handle: string): InstanceKey {
  return `${base}${HANDLE_KEY_SEPARATOR}${handle}`;
}

/**
 * The session handles open on a router: which instance each was opened on, who owns it, and when it expires.
 *
 * @remarks
 * A handle refused for any reason (unknown, expired, closed, another caller's) gets the same answer, so a caller
 * cannot tell whether a handle it does not own exists.
 */
export class HandleLedger {
  private readonly handles = new Map<string, OpenHandle>();
  private readonly settings: IsolationSettings;
  private readonly onExpire: (key: InstanceKey) => void;

  /**
   * Builds an empty ledger.
   *
   * @param onExpire - Told the instance key of a handle that went unused for the idle timeout, after it is forgotten.
   * @param [overrides] - Settings replacing {@link ISOLATION_DEFAULTS}.
   */
  constructor(onExpire: (key: InstanceKey) => void, overrides: Partial<IsolationSettings> = {}) {
    this.onExpire = onExpire;
    this.settings = { ...ISOLATION_DEFAULTS, ...overrides };
  }

  /** How long a handle lives without a call, in ms. */
  get idleTimeoutMs(): number {
    return this.settings.handleIdleTimeoutMs;
  }

  /**
   * Opens a handle on an instance.
   *
   * @param base - The instance.
   * @param owner - Who opens it.
   * @returns The new handle.
   * @throws {@link HandleError} when the instance already has as many handles as it may.
   */
  open(base: InstanceKey, owner: string): string {
    const openOnBase = [...this.handles.values()].filter((entry) => entry.base === base).length;
    if (openOnBase >= this.settings.maxHandlesPerInstance) {
      throw new HandleError(
        `Too many sessions are open on this server (${this.settings.maxHandlesPerInstance}). Close one with close_session first.`,
      );
    }
    const handle = `${HANDLE_PREFIX}${randomBytes(HANDLE_BYTES).toString('base64url')}`;
    this.handles.set(handle, { base, owner, timer: this.startTimer(handle) });
    return handle;
  }

  /**
   * Finds the instance a handle reaches, and restarts its idle clock.
   *
   * @param base - The instance the call is for; a handle opened on another one is refused.
   * @param handle - The handle the caller sent.
   * @param owner - Who sends it.
   * @returns The handle's own instance key.
   * @throws {@link HandleError} for a handle that is unknown, expired, closed, opened elsewhere or someone else's.
   */
  resolve(base: InstanceKey, handle: string, owner: string): InstanceKey {
    const entry = this.owned(base, handle, owner);
    clearTimeout(entry.timer);
    entry.timer = this.startTimer(handle);
    return handleInstanceKey(base, handle);
  }

  /**
   * Closes a handle.
   *
   * @param base - The instance the call is for.
   * @param handle - The handle.
   * @param owner - Who closes it.
   * @throws {@link HandleError} as {@link resolve} does.
   */
  close(base: InstanceKey, handle: string, owner: string): void {
    const entry = this.owned(base, handle, owner);
    clearTimeout(entry.timer);
    this.handles.delete(handle);
  }

  /**
   * Forgets every handle opened on the instances `drop` picks, without telling `onExpire`.
   *
   * @param drop - Says whether a base instance's handles go.
   * @returns The instance keys of the handles forgotten.
   */
  forgetWhere(drop: (base: InstanceKey) => boolean): InstanceKey[] {
    const forgotten: InstanceKey[] = [];
    for (const [handle, entry] of this.handles) {
      if (drop(entry.base)) {
        clearTimeout(entry.timer);
        this.handles.delete(handle);
        forgotten.push(handleInstanceKey(entry.base, handle));
      }
    }
    return forgotten;
  }

  /**
   * Lists the open handles.
   *
   * @returns Each handle's own instance key and the base instance it was opened on.
   */
  instances(): { key: InstanceKey; base: InstanceKey }[] {
    return [...this.handles].map(([handle, { base }]) => ({ key: handleInstanceKey(base, handle), base }));
  }

  /**
   * Forgets every handle, at shutdown, so no timer is left behind.
   *
   * @returns The instance keys of the handles forgotten.
   */
  clear(): InstanceKey[] {
    return this.forgetWhere(() => true);
  }

  /**
   * Finds a handle its caller may use.
   *
   * @param base - The instance the call is for.
   * @param handle - The handle.
   * @param owner - Who sends it.
   * @returns The entry.
   * @throws {@link HandleError} with one answer for every way it can fail.
   */
  private owned(base: InstanceKey, handle: string, owner: string): OpenHandle {
    const entry = this.handles.get(handle);
    const isUsable = entry !== undefined && entry.base === base && entry.owner === owner;
    if (isUsable === false) {
      throw new HandleError(
        `Unknown or expired session_handle "${handle}". Call open_session for a new one, and pass it on every call.`,
      );
    }
    return entry;
  }

  /**
   * Starts a handle's idle clock.
   *
   * @param handle - The handle.
   * @returns The timer, which does not keep the process alive.
   */
  private startTimer(handle: string): NodeJS.Timeout {
    const timer = setTimeout(() => {
      const entry = this.handles.get(handle);
      if (entry === undefined) {
        return;
      }
      this.handles.delete(handle);
      this.onExpire(handleInstanceKey(entry.base, handle));
    }, this.settings.handleIdleTimeoutMs);
    timer.unref();
    return timer;
  }
}
