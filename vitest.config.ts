import { createRequire } from 'node:module';
import { defineConfig } from 'vitest/config';
import biomeConfig from './biome.json' with { type: 'json' };

const resolve = createRequire(import.meta.url).resolve;

/** The files copied from shadcn/ui and cubeui: the ones biome.json turns the linter off for. */
const VENDORED_FILES = biomeConfig.overrides.flatMap(({ includes, linter }) =>
  'enabled' in linter && !linter.enabled ? includes : [],
);

export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      // Files no test imports are listed too, at 0%.
      include: ['server/src/**/*.ts', 'shared/src/**/*.ts', 'app/src/**/*.{ts,tsx}'],
      exclude: [
        '**/__generated__/**',
        '**/*.gen.ts',
        ...VENDORED_FILES,
        '**/__tests__/**',
        '**/*.test.{ts,tsx}',
        '**/*.stories.tsx',
        'app/src/storybook/**',
        'app/src/render-with-providers.tsx',
        'app/src/test-setup.ts',
      ],
      reporter: ['text', 'html', 'json-summary'],
    },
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
          // Tests run slower under coverage on a busy machine.
          testTimeout: 30_000,
          include: ['server/src/**/*.test.ts', 'shared/src/**/*.test.ts'],
        },
      },
      'app/vitest.config.ts',
      'app/vitest.stories.config.ts',
    ],
  },
});
