import { useSyncExternalStore } from 'react';

// The session the UI signed in with: a bearer token in `localStorage`, never a cookie, and a small store so the app
// frame hears when it is kept or dropped. The API client drops it when the server answers UNAUTHENTICATED, and the
// root route sends the browser to sign-in once there is none.

/** The `localStorage` key the session token is kept under. */
export const SESSION_STORAGE_KEY = 'mcp-router.session';

/**
 * The `sessionStorage` key set when the user signed out, so a trusted network's sign-in page waits for them rather
 * than signing them straight back in. Per tab: a new tab, or the next sign-in, clears it.
 */
export const SIGNED_OUT_STORAGE_KEY = 'mcp-router.signed-out';

/** A subscriber to the session. */
type Listener = () => void;

const listeners = new Set<Listener>();

/** Tells every subscriber the session changed. */
function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

/**
 * Reads the session token the UI signed in with.
 *
 * @returns The token, or null when signed out or when storage is unavailable.
 */
export function sessionToken(): string | null {
  try {
    return window.localStorage.getItem(SESSION_STORAGE_KEY);
  } catch {
    return null;
  }
}

/**
 * Keeps a new session token.
 *
 * @param token - The token a sign-in answered with.
 */
export function keepSession(token: string): void {
  try {
    window.localStorage.setItem(SESSION_STORAGE_KEY, token);
  } catch {
    // Without storage there is nowhere to keep it: the UI stays signed out, as sessionToken reads.
  }
  try {
    window.sessionStorage.removeItem(SIGNED_OUT_STORAGE_KEY);
  } catch {
    // Nothing kept, so nothing to clear.
  }
  emit();
}

/** How the session was dropped. */
export interface ForgetSessionOptions {
  /**
   * The user signed out, rather than the server refusing the session: remembered for this tab, see
   * {@link hasSignedOut}.
   * @defaultValue false
   */
  signedOut?: boolean;
}

/**
 * Forgets the session token, signing the UI out.
 *
 * @param [options] - Whether the user asked to sign out.
 */
export function forgetSession({ signedOut = false }: ForgetSessionOptions = {}): void {
  try {
    window.localStorage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    // Nothing kept, so nothing to forget.
  }
  if (signedOut) {
    try {
      window.sessionStorage.setItem(SIGNED_OUT_STORAGE_KEY, 'true');
    } catch {
      // Without storage the sign-in page cannot tell, and a trusted network signs the user back in.
    }
  }
  emit();
}

/**
 * Tells whether the user signed out in this tab, since they last signed in.
 *
 * @returns True after a sign-out the user asked for; false otherwise, or when storage is unavailable.
 */
export function hasSignedOut(): boolean {
  try {
    return window.sessionStorage.getItem(SIGNED_OUT_STORAGE_KEY) !== null;
  } catch {
    return false;
  }
}

/**
 * Subscribes to changes of the session.
 *
 * @param listener - Called with nothing on every change.
 * @returns The unsubscribe function.
 */
function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Subscribes a component to the session.
 *
 * @returns Whether the UI holds a session; false once a sign-out or a refused request has dropped it.
 */
export function useHasSession(): boolean {
  return useSyncExternalStore(subscribe, () => sessionToken() !== null);
}
