import { defineConfig } from 'vitest/config';

// The timezone tests build Intl formatters; on a loaded low-CPU dev machine the first one can take
// >5s. A larger timeout keeps the gate deterministic without masking real failures.
export default defineConfig({
  test: { testTimeout: 20_000, hookTimeout: 20_000 },
});
