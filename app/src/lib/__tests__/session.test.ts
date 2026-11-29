import { afterEach, describe, expect, it } from 'vitest';
import { forgetSession, hasSignedOut, keepSession, sessionToken } from '@/lib/session';

describe('the session', () => {
  afterEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it('remembers a sign-out the user asked for, until the next sign-in', () => {
    keepSession('token');
    forgetSession({ signedOut: true });
    expect(sessionToken()).toBeNull();
    expect(hasSignedOut()).toBe(true);

    keepSession('again');
    expect(hasSignedOut()).toBe(false);
  });

  it('does not count a refused session as signing out', () => {
    keepSession('token');
    forgetSession();
    expect(sessionToken()).toBeNull();
    expect(hasSignedOut()).toBe(false);
  });
});
