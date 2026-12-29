import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { supabaseAiDeps, supabaseAiUsage } from "./supabase-deps";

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

  // AC-08-29: the enrich check counts live only on the `ai_call` event; the `ai_calls` row is unchanged (no migration).
  it("writes the same row when the entry carries event props (AC-08-29)", async () => {
    const { client, inserts } = fakeClient({ user: { id: USER_ID } });
    const withProps = {
      ...entry,
      kind: "enrich" as const,
      outcome: "ok" as const,
      eventProps: { items: 3, items_failed: 1, failed_checks: { "item.missing": 1 } },
    };
    await supabaseAiDeps(client).log(withProps);
    expect(inserts).toEqual([
      {
        table: "ai_calls",
        row: {
          user_id: USER_ID,
          kind: "enrich",
          outcome: "ok",
          latency_ms: 8000,
          model: "deepseek-flash",
          tokens_in: null,
          tokens_out: null,
          cached: false,
        },
      },
    ]);
  });
});

// AC-08-29 "Unchanged" / AC-08-02: rate limits count every call that is not a cache hit and not refused, whatever its
// outcome, so an enrich call logged `ok` instead of `invalid` changes no count.
describe("supabaseAiUsage counts ok and invalid enrich rows the same (AC-08-02, AC-08-29)", () => {
  type Row = { user_id: string; kind: string; outcome: string; cached: boolean; created_at: string };

  /** A query builder that applies eq / neq / gte filters to in-memory `ai_calls` rows. */
  function usageClient(rows: Row[]) {
    const query = (filtered: Row[]) => {
      const q = {
        select: () => q,
        eq: (col: keyof Row, v: unknown) => query(filtered.filter((r) => r[col] === v)),
        neq: (col: keyof Row, v: unknown) => query(filtered.filter((r) => r[col] !== v)),
        gte: (col: keyof Row, v: string) => query(filtered.filter((r) => String(r[col]) >= v)),
        order: () => q,
        limit: () => Promise.resolve({ data: filtered.map((r) => ({ kind: r.kind, created_at: r.created_at })), error: null }),
      };
      return q;
    };
    return { from: () => query(rows) } as unknown as SupabaseClient;
  }

  const since = new Date("2026-12-29T00:00:00.000Z");
  const row = (outcome: string, cached = false): Row => ({
    user_id: USER_ID,
    kind: "enrich",
    outcome,
    cached,
    created_at: "2026-12-29T10:00:00.000Z",
  });

  it("an ok row and an invalid row each count once; a cache hit and a rate_limited row do not count", async () => {
    const usage = supabaseAiUsage(usageClient([row("ok"), row("invalid"), row("ok", true), row("rate_limited")]));
    const counted = await usage.countedCalls(USER_ID, since);
    expect(counted).toHaveLength(2);

    const okOnly = await supabaseAiUsage(usageClient([row("ok"), row("ok")])).countedCalls(USER_ID, since);
    const invalidOnly = await supabaseAiUsage(usageClient([row("invalid"), row("invalid")])).countedCalls(USER_ID, since);
    expect(okOnly).toHaveLength(invalidOnly.length);
  });
});
