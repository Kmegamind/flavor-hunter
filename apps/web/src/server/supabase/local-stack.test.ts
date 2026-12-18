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

/** True only for the stack on this machine; guards against signing in to a real project by mistake. */
function isLocalStackUrl(value: string): boolean {
  try {
    return ["127.0.0.1", "localhost", "[::1]"].includes(new URL(value).hostname);
  } catch {
    return false;
  }
}

const hasEnv =
  !!process.env.NEXT_PUBLIC_SUPABASE_URL && !!process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const hasStack = hasEnv && isLocalStackUrl(process.env.NEXT_PUBLIC_SUPABASE_URL!);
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

describe("isLocalStackUrl", () => {
  it.each(["http://127.0.0.1:54321", "http://localhost:54321", "http://[::1]:54321"])(
    "accepts the local stack at %s",
    (url) => expect(isLocalStackUrl(url)).toBe(true),
  );

  it.each(["https://abcdefghijklmnopqrst.supabase.co", "http://127.0.0.1.example.com", "not a url"])(
    "refuses %s, so these tests never sign in to a real project",
    (url) => expect(isLocalStackUrl(url)).toBe(false),
  );
});

describe("local Supabase stack", () => {
  it.runIf(required)("is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(hasEnv, "NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY are not set").toBe(true);
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL is not a local stack URL").toBe(true);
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
