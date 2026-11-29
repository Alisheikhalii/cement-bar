import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// Vitest 4: projects replace the removed `vitest.workspace.*` file (see DECISIONS P4 / Q-M2).
// `--project unit` runs unit tests, `--project int` runs the Postgres/Redis integration suite.
export default defineConfig({
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: {
    globals: false,
    environment: 'node',
    passWithNoTests: false,
    projects: [
      {
        extends: true,
        test: { name: 'unit', include: ['src/**/*.spec.ts'] },
      },
      {
        extends: true,
        test: {
          name: 'int',
          include: ['test/**/*.int.test.ts'],
          setupFiles: ['test/setup-env.ts'],
          globalSetup: ['test/setup-int.ts'],
          fileParallelism: false,
          pool: 'forks',
          testTimeout: 60_000,
          hookTimeout: 120_000,
        },
      },
    ],
  },
});
