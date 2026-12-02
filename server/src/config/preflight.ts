// The first import of index.ts: refuses a misconfigured router before anything opens, with a sentence and no stack.
import { errorMessage } from '@cubicecho/server-kit/graphql';
import { SETTINGS_DEFAULTS } from '@mcp-router/shared';
import { databaseUrl, listenPort, publicUrl, refuseBadAuthConfig } from './env.ts';

/**
 * Says what is wrong with the configuration and how to fix it, and exits 1.
 *
 * @param message - The sentence an operator reads.
 * @returns Never: the process ends.
 */
export function fatal(message: string): never {
  console.error(`[config] ${message}`);
  process.exit(1);
}

/**
 * Runs one check of the environment, turning its refusal into a fatal sentence.
 *
 * @param refuse - Throws with what to fix when the configuration is wrong.
 */
function preflight(refuse: () => unknown): void {
  try {
    refuse();
  } catch (error) {
    fatal(errorMessage(error));
  }
}

preflight(databaseUrl);
preflight(refuseBadAuthConfig);
preflight(publicUrl);
// Only PORT is read here: the stored port it falls back to is checked when it is saved.
preflight(() => listenPort(SETTINGS_DEFAULTS.port));
