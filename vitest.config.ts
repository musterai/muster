import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.{ts,tsx}'],
    pool: 'threads',
    // Run every test file serially in one worker (the Vitest 4+ replacement
    // for poolOptions.threads.singleThread). CI points the suite at a single
    // shared Postgres database, so files must not run concurrently.
    maxWorkers: 1,
    isolate: false,
  },
});
