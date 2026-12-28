/**
 * AC-08-28 (launch blocker B2, known issue 2026-12-18; coordinator default 2026-12-28): a signed-in user can no longer
 * delete or update any `ai_calls` row, their own included. The request fails with a permission error (Postgres
 * `42501`), the row is unchanged and the rate-limit counts (AC-08-02) stay the same, so a user cannot reset a limit by
 * deleting rows or moving `created_at` back. What still works: the user inserts and reads their own rows (the server
 * logs each call with the user's session, AC-08-03), another user's rows stay invisible, Start over keeps the rows
 * (`reset=keep`, 09) and `delete_account` (secret key) still removes them (09 AC-09-14).
 * Runs against the local Supabase stack; skipped without one unless FH_REQUIRE_SUPABASE_TESTS=1.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { supabaseAiUsage } from "../../src/server/ai/supabase-deps";
import { createThrowawayUser, dropUsers, secretClient, signIn, type ThrowawayUser } from "./account-fixtures";
import { connectDb, hasStack, required } from "./helpers";

const DENIED = "42501"; // insufficient_privilege

const callRow = (userId: string, over: Record<string, unknown> = {}) => ({
  user_id: userId,
  kind: "reasons",
  outcome: "ok",
  latency_ms: 900,
  model: "test-model",
  tokens_in: 10,
  tokens_out: 5,
  cached: false,
  ...over,
});

describe("ai_calls: no user delete or update (AC-08-28)", () => {
  it.runIf(required)("the local stack is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY unset or not local").toBe(true);
  });

  describe.runIf(hasStack)("on the local stack", () => {
    let db: pg.Client;
    let me: ThrowawayUser;
    let other: ThrowawayUser;
    let asMe: SupabaseClient;
    let asOther: SupabaseClient;
    const created: string[] = [];

    /** The user's ai_calls rows as the database owner sees them (bypasses RLS), oldest first. */
    const rowsOf = async (userId: string) =>
      (
        await db.query(
          "select id, kind, outcome, created_at, cached from public.ai_calls where user_id = $1 order by id",
          [userId],
        )
      ).rows;
    const since = () => new Date(Date.now() - 24 * 60 * 60 * 1000);
    const counted = async () => (await supabaseAiUsage(asMe).countedCalls(me.id, since())).length;

    beforeAll(async () => {
      db = await connectDb();
      const admin = secretClient();
      me = await createThrowawayUser(admin, "ai-calls-me");
      other = await createThrowawayUser(admin, "ai-calls-other");
      created.push(me.id, other.id);
      const a = await signIn(me);
      const b = await signIn(other);
      if (a.error || b.error) throw new Error(`sign-in failed: ${a.error ?? b.error}`);
      asMe = a.client;
      asOther = b.client;
    });
    beforeEach(async () => {
      await db.query("delete from public.ai_calls where user_id = any ($1::uuid[])", [created]);
      for (const userId of created) {
        for (let i = 0; i < 3; i++) {
          await db.query(
            `insert into public.ai_calls (user_id, kind, outcome, latency_ms, model, cached)
             values ($1, 'reasons', 'ok', 900, 'test-model', false)`,
            [userId],
          );
        }
      }
    });
    afterAll(async () => {
      if (db) await dropUsers(db, created);
      await db?.end();
    });

    it("deleting one's own row fails with 42501; the row and the rate-limit count stay", async () => {
      const before = await rowsOf(me.id);
      const countBefore = await counted();
      expect(countBefore).toBe(3);
      const res = await asMe.from("ai_calls").delete().eq("id", before[0].id).select();
      expect(res.error?.code).toBe(DENIED);
      expect(await rowsOf(me.id)).toEqual(before);
      expect(await counted()).toBe(countBefore);
    });

    it("deleting all one's own rows at once fails with 42501 and deletes nothing", async () => {
      const before = await rowsOf(me.id);
      const res = await asMe.from("ai_calls").delete().eq("user_id", me.id);
      expect(res.error?.code).toBe(DENIED);
      expect(await rowsOf(me.id)).toEqual(before);
    });

    it("moving one's own created_at back a day fails with 42501; the row and the count stay", async () => {
      const before = await rowsOf(me.id);
      const countBefore = await counted();
      const dayAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
      const res = await asMe.from("ai_calls").update({ created_at: dayAgo }).eq("user_id", me.id).select();
      expect(res.error?.code).toBe(DENIED);
      expect(await rowsOf(me.id)).toEqual(before);
      expect(await counted()).toBe(countBefore);
    });

    it("changing one's own kind or outcome fails with 42501 and leaves the row unchanged", async () => {
      const before = await rowsOf(me.id);
      for (const patch of [{ kind: "lookup" }, { outcome: "rate_limited" }, { cached: true }]) {
        const res = await asMe.from("ai_calls").update(patch).eq("id", before[0].id).select();
        expect(res.error?.code, JSON.stringify(patch)).toBe(DENIED);
      }
      expect(await rowsOf(me.id)).toEqual(before);
    });

    it("an upsert over one's own row fails and leaves it unchanged", async () => {
      const before = await rowsOf(me.id);
      const res = await asMe
        .from("ai_calls")
        .upsert({ ...callRow(me.id), id: before[0].id, created_at: new Date(0).toISOString() });
      expect(res.error).not.toBeNull();
      expect(await rowsOf(me.id)).toEqual(before);
    });

    it("still inserts and reads one's own rows (the server's call log)", async () => {
      const ins = await asMe.from("ai_calls").insert(callRow(me.id));
      expect(ins.error).toBeNull();
      const own = await asMe.from("ai_calls").select("user_id");
      expect(own.error).toBeNull();
      expect(own.data).toHaveLength(4);
      expect(own.data!.every((r) => r.user_id === me.id)).toBe(true);
      expect(await counted()).toBe(4);
    });

    it("never sees, adds to or changes another user's rows", async () => {
      const before = await rowsOf(other.id);
      const read = await asMe.from("ai_calls").select("*").eq("user_id", other.id);
      expect(read.error !== null || read.data!.length === 0).toBe(true);
      expect((await asMe.from("ai_calls").insert(callRow(other.id))).error?.code).toBe(DENIED);
      await asMe.from("ai_calls").update({ kind: "lookup" }).eq("user_id", other.id);
      await asMe.from("ai_calls").delete().eq("user_id", other.id);
      expect(await rowsOf(other.id)).toEqual(before);
      // the other user still reads their own rows
      expect((await asOther.from("ai_calls").select("id")).data).toHaveLength(3);
    });

    it("Start over keeps the user's ai_calls rows", async () => {
      const before = await rowsOf(me.id);
      expect((await asMe.rpc("start_over")).error).toBeNull();
      expect(await rowsOf(me.id)).toEqual(before);
    });

    it("delete_account (secret key) still removes every ai_calls row of the user", async () => {
      // not added to `created`: delete_account removes the Auth user, so beforeEach must not write rows for it
      const gone = await createThrowawayUser(secretClient(), "ai-calls-gone");
      await db.query(
        `insert into public.ai_calls (user_id, kind, outcome, latency_ms, model) values ($1, 'lookup', 'ok', 1, 'm')`,
        [gone.id],
      );
      expect(await rowsOf(gone.id)).toHaveLength(1);
      const { data, error } = await secretClient().rpc("delete_account", { p_user_id: gone.id });
      expect(error).toBeNull();
      expect(data).toBe("deleted");
      expect(await rowsOf(gone.id)).toEqual([]);
    });

    it("the catalog: ai_calls has select and insert policies only, and authenticated has no delete or update grant", async () => {
      const { rows: policies } = await db.query<{ cmd: string }>(
        "select cmd from pg_policies where schemaname = 'public' and tablename = 'ai_calls' order by cmd",
      );
      expect(policies.map((p) => p.cmd)).toEqual(["INSERT", "SELECT"]);
      const { rows } = await db.query<{ del: boolean; upd: boolean; ins: boolean; sel: boolean }>(
        `select has_table_privilege('authenticated', 'public.ai_calls', 'DELETE') as del,
                has_table_privilege('authenticated', 'public.ai_calls', 'UPDATE') as upd,
                has_table_privilege('authenticated', 'public.ai_calls', 'INSERT') as ins,
                has_table_privilege('authenticated', 'public.ai_calls', 'SELECT') as sel`,
      );
      expect(rows[0]).toEqual({ del: false, upd: false, ins: true, sel: true });
      const { rows: cols } = await db.query<{ any: boolean }>(
        "select has_any_column_privilege('authenticated', 'public.ai_calls', 'UPDATE') as any",
      );
      expect(cols[0].any).toBe(false);
    });
  });
});
