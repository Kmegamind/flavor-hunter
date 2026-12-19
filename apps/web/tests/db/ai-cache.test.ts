/**
 * Issue #76 (AC-08-02, AC-08-06) against the local Supabase stack:
 *   - the shared `ai_cache` is closed to signed-in and signed-out clients and open to the secret-key client;
 *   - the Supabase cache store (src/server/ai/supabase-deps.ts) shares lookup rows across users through the
 *     secret-key client and keeps per-user rows (`ai_user_cache`) private to their owner;
 *   - the rate-limit counts read only the caller's own real calls (no cache hits, no refusals).
 * Deletes its own rows afterwards. Skipped without a stack unless FH_REQUIRE_SUPABASE_TESTS=1.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { cacheRef } from "../../src/server/ai/cache";
import { supabaseAiCache, supabaseAiUsage } from "../../src/server/ai/supabase-deps";
import { apiClient, connectDb, hasStack, required, signedInClient, TEST_USERS } from "./helpers";

const A = TEST_USERS.A.id;
const B = TEST_USERS.B.id;
const DENIED = "42501"; // insufficient_privilege
const HASH_SHARED = "f".repeat(63) + "1";
const HASH_USER = "f".repeat(63) + "2";
const NOW = new Date();
const LATER = new Date(NOW.getTime() + 60 * 60 * 1000);

function secretClient(): SupabaseClient {
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!key) throw new Error("SUPABASE_SECRET_KEY is not set (npm run -s db:env)");
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

describe("AI cache and rate-limit counts", () => {
  it.runIf(required)("the local stack is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY unset or not local").toBe(true);
  });

  describe.runIf(hasStack)("on the local stack", () => {
    let db: pg.Client;
    let clientA: SupabaseClient;
    let clientB: SupabaseClient;

    async function cleanup(): Promise<void> {
      await db.query("delete from public.ai_cache where key_hash = any ($1::text[])", [[HASH_SHARED, HASH_USER]]);
      await db.query("delete from public.ai_user_cache where user_id = any ($1::uuid[])", [[A, B]]);
      await db.query("delete from public.ai_calls where user_id = any ($1::uuid[])", [[A, B]]);
    }

    beforeAll(async () => {
      db = await connectDb();
      await cleanup();
      [clientA, clientB] = await Promise.all([signedInClient("A"), signedInClient("B")]);
    });
    afterAll(async () => {
      if (db) await cleanup();
      await db?.end();
    });

    describe("ai_cache is server-only", () => {
      const row = {
        kind: "lookup",
        key_hash: HASH_SHARED,
        model: "deepseek-flash",
        output: { planted: true },
        expires_at: LATER.toISOString(),
      };

      it.each([
        ["a signed-out visitor", async () => apiClient()],
        ["a signed-in user", async () => signedInClient("A")],
      ])("%s can neither read nor write it", async (_label, make) => {
        const client = await make();
        const read = await client.from("ai_cache").select("key_hash").limit(1);
        expect(read.error?.code).toBe(DENIED);
        const write = await client.from("ai_cache").insert(row);
        expect(write.error?.code).toBe(DENIED);
        const { rowCount } = await db.query("select 1 from public.ai_cache where key_hash = $1", [HASH_SHARED]);
        expect(rowCount).toBe(0);
      });

      it("the secret-key client can write and read it", async () => {
        const admin = secretClient();
        expect((await admin.from("ai_cache").upsert(row)).error).toBeNull();
        const { data, error } = await admin.from("ai_cache").select("output").eq("key_hash", HASH_SHARED).single();
        expect(error).toBeNull();
        expect(data?.output).toEqual({ planted: true });
        await db.query("delete from public.ai_cache where key_hash = $1", [HASH_SHARED]);
      });
    });

    describe("the Supabase cache store (AC-08-06)", () => {
      it("shares a lookup row across users through the secret-key client", async () => {
        const storeA = supabaseAiCache(clientA, secretClient);
        const storeB = supabaseAiCache(clientB, secretClient);
        const value = { output: { status: "not_found" }, model: "deepseek-flash" };

        await storeA.write(cacheRef("lookup", A, HASH_SHARED), value, LATER);
        expect(await storeB.read(cacheRef("lookup", B, HASH_SHARED), NOW)).toEqual(value);

        const { rows } = await db.query("select * from public.ai_cache where key_hash = $1", [HASH_SHARED]);
        expect(rows).toHaveLength(1);
        expect(Object.keys(rows[0])).not.toContain("user_id");
      });

      it("replaces an existing row and ignores an expired one", async () => {
        const store = supabaseAiCache(clientA, secretClient);
        const ref = cacheRef("lookup", A, HASH_SHARED);
        await store.write(ref, { output: { n: 2 }, model: "deepseek-flash" }, LATER);
        expect(await store.read(ref, NOW)).toEqual({ output: { n: 2 }, model: "deepseek-flash" });
        expect(await store.read(ref, new Date(LATER.getTime() + 1))).toBeNull();
      });

      it("keeps a reason row private to its owner", async () => {
        const storeA = supabaseAiCache(clientA, secretClient);
        const storeB = supabaseAiCache(clientB, secretClient);
        const value = { output: { reasons: ["Silky noodles."] }, model: "deepseek-flash" };

        await storeA.write(cacheRef("reasons", A, HASH_USER), value, LATER);
        expect(await storeA.read(cacheRef("reasons", A, HASH_USER), NOW)).toEqual(value);
        expect(await storeB.read(cacheRef("reasons", B, HASH_USER), NOW)).toBeNull();
        // B cannot reach A's row even by asking for A's user id: row level security filters it out.
        expect(await storeB.read({ kind: "reasons", keyHash: HASH_USER, userId: A }, NOW)).toBeNull();
        await expect(
          storeB.write({ kind: "reasons", keyHash: HASH_USER, userId: A }, value, LATER),
        ).rejects.toThrow(/ai_user_cache write failed/);
      });
    });

    describe("the rate-limit counts (AC-08-02)", () => {
      it("count only the caller's own real calls", async () => {
        const row = (user: string, kind: string, outcome: string, cached: boolean, ageMin: number) => [
          user,
          kind,
          outcome,
          cached,
          new Date(NOW.getTime() - ageMin * 60_000).toISOString(),
        ];
        const rows = [
          row(A, "lookup", "ok", false, 5),
          row(A, "reasons", "timeout", false, 10),
          row(A, "lookup", "ok", true, 15), // cache hit: not counted
          row(A, "lookup", "rate_limited", false, 20), // refused: not counted
          row(A, "recipe", "ok", false, 25 * 60), // older than a day
          row(B, "lookup", "ok", false, 5), // another user
        ];
        for (const r of rows) {
          await db.query(
            `insert into public.ai_calls (user_id, kind, outcome, cached, created_at, latency_ms, model)
             values ($1, $2, $3, $4, $5, 0, 'deepseek-flash')`,
            r,
          );
        }
        const since = new Date(NOW.getTime() - 24 * 60 * 60_000);
        const calls = await supabaseAiUsage(clientA).countedCalls(A, since);
        expect(calls.map((c) => c.kind).sort()).toEqual(["lookup", "reasons"]);
        // B's client cannot count A's calls (row level security), so it sees none.
        expect(await supabaseAiUsage(clientB).countedCalls(A, since)).toEqual([]);
      });
    });
  });
});
