/**
 * Issue #320: `public.save_homes(place_codes text[])` on the local Supabase stack
 * (docs/features/05-my-taste.md AC-05-39, AC-05-40 [privacy]; AC-05-34, AC-05-35, AC-05-38; 09 AC-09-07).
 * Written before the code (test writer, issue #320).
 *
 * Calls go through the Data API as signed-in users (row level security applies) or signed out (anon), the way the
 * app calls it; `db` (the postgres role) only sets up, inspects and forces errors with throwaway triggers.
 * Skipped without a stack unless FH_REQUIRE_SUPABASE_TESTS=1.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import type { AppEventRow, EventStore } from "../../src/server/events/log-event";
import { saveMyHomes } from "../../src/server/my-taste/homes";
import { saveStep } from "../../src/server/onboarding/flow";
import { supabaseOnboardingStore } from "../../src/server/onboarding/supabase-store";
import { placeIndex } from "../../src/server/places/places";
import { OnboardingInputError } from "../../src/server/repos/onboarding";
import { apiClient, connectDb, hasStack, insertAsOwner, required, signedInClient, TEST_USERS } from "./helpers";

const A = TEST_USERS.A.id;
const B = TEST_USERS.B.id;
// ISO 3166 user-assigned codes (QM to QZ): never a real place. QZ is never added to places (the unknown code).
const PLACES = [
  { iso2: "QM", display_name: "Save Test Land", flag_emoji: null },
  { iso2: "QN", display_name: "Save Test Isle", flag_emoji: null },
  { iso2: "QP", display_name: "Save Test Coast", flag_emoji: null },
  { iso2: "QR", display_name: "Save Test Fault", flag_emoji: null },
] as const;
const CODES = PLACES.map((p) => p.iso2);
const UNKNOWN = "QZ";
const TRIGGER_FN = "fh_test_320_fail";

describe("save_homes (issue #320)", () => {
  it.runIf(required)("the local stack is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY unset or not local").toBe(true);
  });

  describe.runIf(hasStack)("on the local stack", () => {
    let db: pg.Client;
    let asA: SupabaseClient;
    let asA2: SupabaseClient;
    let asB: SupabaseClient;

    const stored = async (userId: string) =>
      (
        await db.query<{ place_code: string; position: number }>(
          "select place_code, position from public.user_homes where user_id = $1 order by position",
          [userId],
        )
      ).rows;
    const expectStored = async (userId: string, codes: string[]) =>
      expect(await stored(userId)).toEqual(codes.map((place_code, i) => ({ place_code, position: i + 1 })));
    /** Sets a user's homes directly (postgres role), so setup does not depend on the function under test. */
    const seed = async (userId: string, codes: string[]) => {
      await db.query("delete from public.user_homes where user_id = $1", [userId]);
      for (const [i, code] of codes.entries()) {
        await db.query("insert into public.user_homes (user_id, place_code, position) values ($1, $2, $3)", [
          userId,
          code,
          i + 1,
        ]);
      }
    };
    const dropTriggers = async () => {
      await db.query("drop trigger if exists fh_test_320_before_insert on public.user_homes");
      await db.query("drop trigger if exists fh_test_320_after_delete on public.user_homes");
      await db.query(`drop function if exists public.${TRIGGER_FN}()`);
    };
    const clear = async () => {
      await dropTriggers();
      await db.query("delete from public.user_homes where user_id = any ($1::uuid[])", [[A, B]]);
    };
    const call = (client: SupabaseClient, codes: string[]) => client.rpc("save_homes", { place_codes: codes });
    /** The call failed, and not because the function is missing (PGRST202), so a refusal is the function's own. */
    const expectRefused = (error: { code?: string; message: string } | null, label: string) => {
      expect(error, label).not.toBeNull();
      expect(error?.code, `${label}: ${error?.message}`).not.toBe("PGRST202");
    };

    beforeAll(async () => {
      db = await connectDb();
      [asA, asA2, asB] = await Promise.all([signedInClient("A"), signedInClient("A"), signedInClient("B")]);
      await db.query("delete from public.places where iso2 = any ($1::text[])", [CODES]);
      for (const p of PLACES) {
        await insertAsOwner(db, { schema: "public", name: "places", qualified: "public.places" }, {
          ...p,
          display_name_source: "place_overrides",
          cuisine_region: "Save Test Region",
          alt_names: [],
          n_catalog_dishes: 0,
          n_catalog_mains: 0,
          n_wc_dishes: 0,
          n_wd_items: 0,
        });
      }
      const { rows } = await db.query("select 1 from public.places where iso2 = $1", [UNKNOWN]);
      if (rows.length > 0) throw new Error(`${UNKNOWN} must not be in places for these tests`);
    });
    beforeEach(clear);
    afterEach(dropTriggers);
    afterAll(async () => {
      if (db) {
        await clear();
        await db.query("delete from public.places where iso2 = any ($1::text[])", [CODES]);
      }
      await db?.end();
    });

    describe("the function (AC-05-40)", () => {
      it("exists once, with place_codes text[] as its only argument (no user id parameter)", async () => {
        const { rows } = await db.query<{ args: string }>(
          `select pg_get_function_identity_arguments(p.oid) as args
             from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'save_homes'`,
        );
        expect(rows).toEqual([{ args: "place_codes text[]" }]);
      });

      it("runs as security invoker with a fixed search_path", async () => {
        const { rows } = await db.query<{ secdef: boolean; config: string[] | null }>(
          `select p.prosecdef as secdef, p.proconfig as config
             from pg_proc p where p.oid = 'public.save_homes(text[])'::regprocedure`,
        );
        expect(rows).toHaveLength(1);
        expect(rows[0].secdef).toBe(false);
        expect((rows[0].config ?? []).some((c) => c.startsWith("search_path="))).toBe(true);
      });

      it("only authenticated may execute it, not anon or public", async () => {
        const { rows } = await db.query<{ anon: boolean; auth: boolean; pub: boolean }>(
          `select has_function_privilege('anon', p.oid, 'execute') as anon,
                  has_function_privilege('authenticated', p.oid, 'execute') as auth,
                  exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                           where a.grantee = 0 and a.privilege_type = 'EXECUTE') as pub
             from pg_proc p where p.oid = 'public.save_homes(text[])'::regprocedure`,
        );
        expect(rows).toEqual([{ anon: false, auth: true, pub: false }]);
      });
    });

    describe("one call replaces the whole list (AC-05-39, AC-05-34)", () => {
      it("stores exactly the given codes, in order, with position 1..n; an empty list clears", async () => {
        const steps = [["QM"], ["QM", "QN"], ["QM", "QN", "QP"], ["QP", "QM", "QN"], ["QN"], ["QN", "QM"], []];
        for (const codes of steps) {
          const { error } = await call(asA, codes);
          expect(error, `save ${codes.join(",") || "(empty)"}`).toBeNull();
          await expectStored(A, codes);
        }
      });

      it("data source: after a save every row has a non-null place_code, position and display name (AC-05-38)", async () => {
        expect((await call(asA, ["QP", "QM", "QN"])).error).toBeNull();
        const { rows } = await db.query<{ place_code: string | null; position: number | null; display_name: string | null }>(
          `select h.place_code, h.position, p.display_name
             from public.user_homes h left join public.places p on p.iso2 = h.place_code
            where h.user_id = $1 order by h.position`,
          [A],
        );
        expect(rows).toHaveLength(3);
        for (const r of rows) {
          expect(r.place_code).not.toBeNull();
          expect(r.position).not.toBeNull();
          expect(r.display_name, `no places row for ${r.place_code}`).not.toBeNull();
        }
      });
    });

    describe("any error leaves the stored rows exactly as before the call (AC-05-39)", () => {
      beforeEach(async () => {
        await seed(A, ["QM", "QN"]);
      });

      it("an error raised while inserting, after the old rows were removed", async () => {
        await db.query(`create function public.${TRIGGER_FN}() returns trigger language plpgsql as $$
          begin raise exception 'forced failure (issue #320 test)'; end $$`);
        await db.query(`create trigger fh_test_320_before_insert before insert on public.user_homes for each row
          when (new.place_code = 'QR') execute function public.${TRIGGER_FN}()`);
        // QM must be removed by this call before QR is written.
        const { error } = await call(asA, ["QN", "QP", "QR"]);
        expectRefused(error, "forced insert error");
        await expectStored(A, ["QM", "QN"]);
      });

      it("an error raised right after an old row was deleted", async () => {
        await db.query(`create function public.${TRIGGER_FN}() returns trigger language plpgsql as $$
          begin raise exception 'forced failure (issue #320 test)'; end $$`);
        // Fires after the row is gone, however the function removes it (QN is not in the new list).
        await db.query(`create trigger fh_test_320_after_delete after delete on public.user_homes for each row
          when (old.place_code = 'QN') execute function public.${TRIGGER_FN}()`);
        const { error } = await call(asA, ["QP"]);
        expectRefused(error, "forced delete error");
        await dropTriggers();
        await expectStored(A, ["QM", "QN"]);
      });

      it.each([
        ["a code not in the places table", [UNKNOWN]],
        ["a known code with a code not in the places table", ["QP", UNKNOWN]],
        ["a code listed twice", ["QP", "QP"]],
        ["a code listed twice among others", ["QM", "QP", "QM"]],
        ["a lower-case code", ["qp"]],
        ["a three-letter code", ["QPP"]],
        ["a code with a digit", ["Q1"]],
        ["an empty string", [""]],
        ["a known code with a malformed one", ["QP", "q"]],
      ])("refuses %s and writes nothing", async (_label, codes) => {
        const { error } = await call(asA, codes as string[]);
        expectRefused(error, (codes as string[]).join(","));
        await expectStored(A, ["QM", "QN"]);
      });
    });

    describe("two calls for the same user at the same time (AC-05-39)", () => {
      it("end with one list in full, never a mix and never a position gap", async () => {
        const first = ["QN", "QP"];
        const second = ["QP", "QM", "QN", "QR"];
        for (let round = 0; round < 10; round++) {
          await seed(A, ["QM"]);
          const results = await Promise.all([call(asA, first), call(asA2, second)]);
          expect(results.some((r) => r.error === null), `round ${round}: neither call succeeded`).toBe(true);
          const rows = await stored(A);
          const codes = rows.map((r) => r.place_code);
          expect([first, second], `round ${round}: stored ${codes.join(",")}`).toContainEqual(codes);
          expect(rows.map((r) => r.position)).toEqual(codes.map((_, i) => i + 1));
        }
      });
    });

    describe("acts only on the signed-in user (AC-05-40, AC-05-38, AC-09-07) [privacy]", () => {
      beforeEach(async () => {
        await seed(B, ["QM", "QN"]);
      });

      it("user A's calls never add, reorder or remove user B's rows", async () => {
        for (const codes of [["QN", "QM"], ["QP"], ["QM", "QN", "QP", "QR"], []]) {
          await call(asA, codes);
          await expectStored(B, ["QM", "QN"]);
        }
        // A's own list is A's alone.
        expect((await call(asA, ["QR"])).error).toBeNull();
        await expectStored(A, ["QR"]);
        await expectStored(B, ["QM", "QN"]);
      });

      it("user B's own call still works after A's calls", async () => {
        await call(asA, []);
        expect((await call(asB, ["QN"])).error).toBeNull();
        await expectStored(B, ["QN"]);
      });

      it("a call with no signed-in user (anon) fails and writes nothing", async () => {
        await seed(A, ["QP"]);
        const count = async () =>
          Number(
            (await db.query("select count(*) from public.user_homes where place_code = any ($1::text[])", [CODES]))
              .rows[0].count,
          );
        const before = await count();
        for (const codes of [["QM"], []]) {
          const { error } = await call(apiClient(), codes);
          expectRefused(error, `anon save ${codes.join(",") || "(empty)"}`);
        }
        expect(await count()).toBe(before);
        await expectStored(A, ["QP"]);
        await expectStored(B, ["QM", "QN"]);
      });

      it("an authenticated call with no user id (auth.uid() is null) fails and writes nothing", async () => {
        for (const codes of [["QM"], []]) {
          await db.query("begin");
          try {
            await db.query("set local role authenticated");
            await db.query("select set_config('request.jwt.claims', '{\"role\":\"authenticated\"}', true)");
            const err = await db.query("select public.save_homes($1::text[])", [codes]).then(
              () => null,
              (e: Error) => e,
            );
            expect(err, `no-uid save ${codes.join(",") || "(empty)"}`).not.toBeNull();
            expect(err?.message).not.toMatch(/does not exist/);
          } finally {
            await db.query("rollback");
          }
        }
        await expectStored(B, ["QM", "QN"]);
      });
    });

    describe("the app writers map a refused code to invalid_input (AC-05-39, AC-05-35)", () => {
      const noEvents = (): EventStore => {
        const rows: AppEventRow[] = [];
        return { lastEvent: async () => null, insert: async (row) => void rows.push(row) };
      };

      beforeEach(async () => {
        await seed(A, ["QM", "QN"]);
      });

      it("the onboarding store throws OnboardingInputError for a code the places table lacks", async () => {
        await expect(supabaseOnboardingStore(asA).saveHomes(A, ["QP", UNKNOWN])).rejects.toBeInstanceOf(
          OnboardingInputError,
        );
        await expectStored(A, ["QM", "QN"]);
      });

      it("onboarding step 1 with a code the places table lacks is invalid_input and stores nothing", async () => {
        const store = {
          ...supabaseOnboardingStore(asA),
          readProfile: async () => null,
          setStep: async () => {},
          setDisplayName: async () => {},
        };
        const result = await saveStep(store, noEvents(), A, { step: 1, displayName: "", homes: ["QP", UNKNOWN] }, 0);
        expect(result).toEqual({ ok: false, errorCode: "invalid_input" });
        await expectStored(A, ["QM", "QN"]);
      });

      it("the Home screen with a stale places list that still has the code is invalid_input and stores nothing", async () => {
        const stale = placeIndex(
          [...PLACES, { iso2: UNKNOWN, display_name: "Gone Test Land", flag_emoji: null }].map((p) => ({
            ...p,
            alt_names: [],
          })),
        );
        const result = await saveMyHomes(supabaseOnboardingStore(asA), noEvents(), A, {
          homes: ["QP", UNKNOWN],
          action: "add",
        }, async () => stale);
        expect(result).toEqual({ ok: false, errorCode: "invalid_input" });
        await expectStored(A, ["QM", "QN"]);
      });

      it("the Home screen save that fails after the delete is save_failed and keeps the stored list", async () => {
        await db.query(`create function public.${TRIGGER_FN}() returns trigger language plpgsql as $$
          begin raise exception 'forced failure (issue #320 test)'; end $$`);
        await db.query(`create trigger fh_test_320_before_insert before insert on public.user_homes for each row
          when (new.place_code = 'QR') execute function public.${TRIGGER_FN}()`);
        const index = placeIndex(PLACES.map((p) => ({ ...p, alt_names: [] })));
        const result = await saveMyHomes(supabaseOnboardingStore(asA), noEvents(), A, {
          homes: ["QN", "QR"],
          action: "add",
        }, async () => index);
        expect(result).toEqual({ ok: false, errorCode: "save_failed" });
        await expectStored(A, ["QM", "QN"]);
      });
    });
  });
});
