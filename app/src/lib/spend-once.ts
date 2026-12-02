import { useEffect, useRef } from 'react';

/**
 * Spends a one-time token once, the first time there is one.
 *
 * @param token - The token; undefined while there is none to spend.
 * @param spend - Called with the token, at most once for this component.
 *
 * @remarks
 * A one-time token works a single time, and strict mode runs effects twice: the ref remembers that it was spent.
 */
export function useSpendOnce(token: string | undefined, spend: (token: string) => void): void {
  const hasSpent = useRef(false);
  useEffect(() => {
    const isUnspent = token !== undefined && hasSpent.current === false;
    if (isUnspent) {
      hasSpent.current = true;
      spend(token);
    }
  });
}
