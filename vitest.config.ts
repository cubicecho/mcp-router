import { createRequire } from 'node:module';
import { defineConfig } from 'vitest/config';

const resolve = createRequire(import.meta.url).resolve;

export default defineConfig({
  test: {
    projects: [
      {
        resolve: {
          alias: [
            // graphql ships no exports map: Vite follows `module` to index.mjs while Node follows
            // `main` to index.js, and the two copies fail each other's instanceof checks.
            { find: /^graphql$/, replacement: resolve('graphql') },
          ],
        },
        test: {
          name: 'server',
          environment: 'node',
          // Forks, not threads: each file starts its own PGlite (WebAssembly), and on threads the run was slower and
          // two files that open one inside a test timed out on a busy machine.
          pool: 'forks',
          sequence: { groupOrder: 0 },
          // Each file starts its own PGlite, which takes over 10 s under coverage on a busy machine.
          testTimeout: 30_000,
          hookTimeout: 30_000,
          include: ['server/src/**/*.test.ts', 'shared/src/**/*.test.ts'],
        },
      },
      'app/vitest.config.ts',
      'app/vitest.stories.config.ts',
    ],
  },
});
