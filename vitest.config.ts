import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.{ts,tsx}'],
    setupFiles: ['tests/setup/forget-remembered.ts'],
    pool: 'threads',
    // Run test files one at a time (the Vitest 4+ replacement for
    // poolOptions.threads.singleThread). CI points the suite at a single
    // shared Postgres database, so files must not run concurrently. Isolation
    // stays on so each file gets a fresh module graph (e.g. the mutable
    // config object), as it did under singleThread.
    maxWorkers: 1,
  },
});
