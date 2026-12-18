/**
 * Integration test against the local Supabase stack (`npm run db:start`), not the real project.
 *
 * It runs when NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY point at a stack
 * (CI exports them from `supabase status`; locally see apps/web/README.md). Otherwise it is skipped,
 * unless FH_REQUIRE_SUPABASE_TESTS=1 (set in CI), where a missing stack is a failure.
 */
import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { parsePublicSupabaseEnv } from "../../lib/supabase-browser";

// Must match supabase/seed.sql. Local-only test accounts on the reserved .test domain.
const TEST_USERS = {
  A: { email: "user-a@flavor-hunter.test", password: "local-test-user-a" },
  B: { email: "user-b@flavor-hunter.test", password: "local-test-user-b" },
} as const;

const hasStack =
  !!process.env.NEXT_PUBLIC_SUPABASE_URL && !!process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const required = process.env.FH_REQUIRE_SUPABASE_TESTS === "1";

function anonClient() {
  const env = parsePublicSupabaseEnv(process.env);
  return createClient(env.supabaseUrl, env.supabasePublishableKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function signIn(user: keyof typeof TEST_USERS) {
  const { email, password } = TEST_USERS[user];
  const { data, error } = await anonClient().auth.signInWithPassword({ email, password });
  expect(error).toBeNull();
  return data;
}

describe("local Supabase stack", () => {
  it.runIf(required)("is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY are not set").toBe(true);
  });

  describe.runIf(hasStack)("seeded test users", () => {
    it.each(["A", "B"] as const)("user %s signs in with the seeded password", async (user) => {
      const data = await signIn(user);
      expect(data.user?.email).toBe(TEST_USERS[user].email);
      expect(data.session?.access_token).toBeTruthy();
    });

    it("users A and B are different accounts", async () => {
      const [a, b] = await Promise.all([signIn("A"), signIn("B")]);
      expect(a.user?.id).toBeTruthy();
      expect(a.user?.id).not.toBe(b.user?.id);
    });

    it("rejects a wrong password", async () => {
      const { error } = await anonClient().auth.signInWithPassword({
        email: TEST_USERS.A.email,
        password: "not-the-password",
      });
      expect(error).not.toBeNull();
    });
  });
});
