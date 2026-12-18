import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { supabaseAiDeps } from "./supabase-deps";

const USER_ID = "00000000-0000-4000-a000-00000000000a";

/** A stand-in for the Supabase client: records table calls, returns canned answers. */
function fakeClient(opts: {
  user?: { id: string; email?: string } | null;
  authError?: boolean;
  displayName?: string | null;
  insertError?: { code: string; message: string } | null;
}) {
  const inserts: { table: string; row: unknown }[] = [];
  const client = {
    auth: {
      getUser: vi.fn(async () =>
        opts.authError
          ? { data: { user: null }, error: { message: "invalid JWT" } }
          : { data: { user: opts.user ?? null }, error: null },
      ),
    },
    from: vi.fn((table: string) => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: opts.displayName === undefined ? null : { display_name: opts.displayName },
            error: null,
          }),
        }),
      }),
      insert: async (row: unknown) => {
        inserts.push({ table, row });
        return { error: opts.insertError ?? null };
      },
    })),
  };
  return { client: client as unknown as SupabaseClient, inserts, getUser: client.auth.getUser };
}

describe("supabaseAiDeps.getSession (AC-08-01)", () => {
  it("returns the verified user's id, email and display name", async () => {
    const { client, getUser } = fakeClient({
      user: { id: USER_ID, email: "a@flavor-hunter.test" },
      displayName: "Mei Lin",
    });
    expect(await supabaseAiDeps(client).getSession()).toEqual({
      userId: USER_ID,
      email: "a@flavor-hunter.test",
      displayName: "Mei Lin",
    });
    expect(getUser).toHaveBeenCalledTimes(1);
  });

  it("returns null when signed out", async () => {
    const { client } = fakeClient({ user: null });
    expect(await supabaseAiDeps(client).getSession()).toBeNull();
  });

  it("returns null when the session token does not verify", async () => {
    const { client } = fakeClient({ authError: true });
    expect(await supabaseAiDeps(client).getSession()).toBeNull();
  });

  it("works without a profile row", async () => {
    const { client } = fakeClient({ user: { id: USER_ID } });
    expect(await supabaseAiDeps(client).getSession()).toEqual({ userId: USER_ID, email: null, displayName: null });
  });
});

describe("supabaseAiDeps.log (AC-08-03)", () => {
  const entry = {
    userId: USER_ID,
    kind: "reasons" as const,
    outcome: "timeout" as const,
    latencyMs: 8000,
    model: "deepseek-flash",
    tokensIn: null,
    tokensOut: null,
    cached: false,
  };

  it("inserts one ai_calls row with kind, latency, outcome and model, and no prompt text", async () => {
    const { client, inserts } = fakeClient({ user: { id: USER_ID } });
    await supabaseAiDeps(client).log(entry);
    expect(inserts).toEqual([
      {
        table: "ai_calls",
        row: {
          user_id: USER_ID,
          kind: "reasons",
          outcome: "timeout",
          latency_ms: 8000,
          model: "deepseek-flash",
          tokens_in: null,
          tokens_out: null,
          cached: false,
        },
      },
    ]);
  });

  it("throws a short error, without the database message, when the insert fails", async () => {
    const { client } = fakeClient({ insertError: { code: "42501", message: "new row violates policy" } });
    await expect(supabaseAiDeps(client).log(entry)).rejects.toThrow("ai_calls insert failed (42501)");
  });
});
