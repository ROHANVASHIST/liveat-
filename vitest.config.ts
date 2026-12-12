import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Only run frontend tests; the backend has its own test setup.
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
