/**
 * Issue #31: public.app_events and the My Taste badge flag on public.profiles, exercised through the Data API as a
 * signed-in user (row level security applies), the way the app's server code calls them.
 * Runs against the local Supabase stack; skipped without one unless FH_REQUIRE_SUPABASE_TESTS=1.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { clearMyTasteBadge, hasMyTasteBadge, setMyTasteBadge } from "../../src/server/badge/my-taste-badge";
import { logEvent } from "../../src/server/events/log-event";
import { supabaseEventStore } from "../../src/server/events/supabase-store";
import { connectDb, hasStack, required, signedInClient, TEST_USERS } from "./helpers";

const A = TEST_USERS.A.id;
const B = TEST_USERS.B.id;

describe("app_events and the My Taste badge", () => {
  it.runIf(required)("the local stack is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY unset or not local").toBe(true);
  });

  describe.runIf(hasStack)("on the local stack", () => {
    let db: pg.Client;
    let asA: SupabaseClient;

    beforeAll(async () => {
      db = await connectDb();
      asA = await signedInClient("A");
    });
    afterAll(async () => {
      await db?.query("delete from public.app_events where user_id = any ($1::uuid[])", [[A, B]]);
      await db?.query("delete from public.profiles where user_id = any ($1::uuid[])", [[A, B]]);
      await db?.end();
    });

    describe("app_events", () => {
      beforeEach(async () => {
        await db.query("delete from public.app_events where user_id = any ($1::uuid[])", [[A, B]]);
      });

      it("is kept by Start over and deleted with the account", async () => {
        const {
          rows: [r],
        } = await db.query<{ comment: string }>(
          "select obj_description('public.app_events'::regclass, 'pg_class') as comment",
        );
        expect(r.comment).toMatch(/\bfh:user_data reset=keep\b/);
      });

      it("logEvent writes the full envelope through the Data API, and the next event keeps the session", async () => {
        const store = supabaseEventStore(asA);
        const first = await logEvent(store, {
          userId: A,
          eventName: "today_opened",
          props: { has_picks: true },
          clientTs: "2026-12-18T11:59:58.000Z",
          engineVersion: "profile-heuristic-0.1.0+weights-none",
        });
        const second = await logEvent(store, { userId: A, eventName: "sign_out" });
        expect(second.session_id).toBe(first.session_id);

        const { rows } = await db.query(
          `select event_id, event_name, props, client_ts, session_id, app_version, engine_version
             from public.app_events where user_id = $1 order by server_ts`,
          [A],
        );
        expect(rows).toHaveLength(2);
        expect(rows[0]).toMatchObject({
          event_id: first.event_id,
          event_name: "today_opened",
          props: { has_picks: true },
          session_id: first.session_id,
          app_version: first.app_version,
          engine_version: "profile-heuristic-0.1.0+weights-none",
        });
        expect((rows[0].client_ts as Date).toISOString()).toBe("2026-12-18T11:59:58.000Z");
        expect(rows[1].engine_version).toBeNull();
      });

      it("a new session starts when the last event is 30 minutes old", async () => {
        const store = supabaseEventStore(asA);
        const first = await logEvent(store, { userId: A, eventName: "today_opened" });
        await db.query(
          "update public.app_events set server_ts = server_ts - interval '31 minutes' where event_id = $1",
          [first.event_id],
        );
        const next = await logEvent(store, { userId: A, eventName: "today_opened" });
        expect(next.session_id).not.toBe(first.session_id);
      });

      it("a user cannot log an event for someone else", async () => {
        await expect(
          logEvent(supabaseEventStore(asA), { userId: B, eventName: "today_opened" }),
        ).rejects.toThrow();
        const { rowCount } = await db.query("select 1 from public.app_events where user_id = $1", [B]);
        expect(rowCount).toBe(0);
      });

      it("the database refuses props that are not an object and badly formed event names", async () => {
        const base = {
          user_id: A,
          session_id: "00000000-0000-4000-c000-000000000001",
          app_version: "0.1.0",
        };
        const badProps = await asA.from("app_events").insert({ ...base, event_name: "x", props: [1] });
        expect(badProps.error).not.toBeNull();
        const badName = await asA.from("app_events").insert({ ...base, event_name: "Eat This", props: {} });
        expect(badName.error).not.toBeNull();
      });
    });

    describe("My Taste badge", () => {
      beforeEach(async () => {
        await db.query("delete from public.profiles where user_id = any ($1::uuid[])", [[A, B]]);
        await db.query("insert into public.profiles (user_id) values ($1), ($2)", [A, B]);
      });

      it("is off for a new profile", async () => {
        expect(await hasMyTasteBadge(asA, A)).toBe(false);
      });

      it("set turns it on, clear turns it off, and both are idempotent", async () => {
        await setMyTasteBadge(asA, A);
        await setMyTasteBadge(asA, A);
        expect(await hasMyTasteBadge(asA, A)).toBe(true);
        await clearMyTasteBadge(asA, A);
        await clearMyTasteBadge(asA, A);
        expect(await hasMyTasteBadge(asA, A)).toBe(false);
      });

      it("one user's badge does not touch another's", async () => {
        await setMyTasteBadge(asA, A);
        await setMyTasteBadge(asA, B); // RLS: matches no row, changes nothing
        const { rows } = await db.query<{ user_id: string; my_taste_badge: boolean }>(
          "select user_id, my_taste_badge from public.profiles where user_id = any ($1::uuid[]) order by user_id",
          [[A, B]],
        );
        expect(rows).toEqual([
          { user_id: A, my_taste_badge: true },
          { user_id: B, my_taste_badge: false },
        ]);
      });

      it("reads as off when the user has no profile row yet", async () => {
        await db.query("delete from public.profiles where user_id = $1", [A]);
        expect(await hasMyTasteBadge(asA, A)).toBe(false);
      });
    });
  });
});
