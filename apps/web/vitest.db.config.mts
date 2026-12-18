import { defineConfig } from "vitest/config";

// Database tests (`npm run test:db`): RLS coverage and two-user isolation against the local Supabase stack.
// Kept apart from the unit tests in src/ because they need the stack; they skip without one unless
// FH_REQUIRE_SUPABASE_TESTS=1 (CI). Files run one at a time: they share the seeded test users' rows.
export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/db/**/*.test.ts"],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
