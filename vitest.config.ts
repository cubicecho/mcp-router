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
          // Forks, not threads: each file starts its own PGlite (WebAssembly), and on threads they share one process,
          // which makes the run slower.
          pool: 'forks',
          // Each database file starts PGlite in `beforeAll`, which can take more than 10 s on a busy machine.
          hookTimeout: 30_000,
          sequence: { groupOrder: 0 },
          include: ['server/src/**/*.test.ts', 'shared/src/**/*.test.ts'],
        },
      },
      'app/vitest.config.ts',
      'app/vitest.stories.config.ts',
    ],
  },
});
