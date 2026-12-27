/**
 * Issue #320: every homes save goes through one call to `public.save_homes(place_codes text[])`
 * (docs/features/05-my-taste.md AC-05-39, AC-05-40). Written before the code (test writer, issue #320).
 *
 * Both writers (onboarding step 1, `saveStep`; the My Taste Home screen, `saveMyHomes`) store homes through
 * `supabaseOnboardingStore(client).saveHomes`. These tests give that store a fake Supabase client that records every
 * `rpc` and `from` call, and check that a homes save is exactly one `rpc("save_homes", { place_codes })` call with no
 * user id in it and no direct `user_homes` write; and that a failed call maps to `save_failed` (AC-05-35, no new
 * copy). A code the database refuses maps to `invalid_input`: that path needs the real function and is tested in
 * tests/db/save-homes.test.ts.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import type { AppEventRow, EventStore } from "../events/log-event";
import { saveMyHomes } from "../my-taste/homes";
import { placeIndex } from "../places/places";
import { saveStep } from "./flow";
import { supabaseOnboardingStore } from "./supabase-store";

const USER = "00000000-0000-4000-a000-000000000320";
const PLACES = placeIndex([
  { iso2: "JP", display_name: "Japan", flag_emoji: "\u{1F1EF}\u{1F1F5}", alt_names: [] },
  { iso2: "MX", display_name: "Mexico", flag_emoji: "\u{1F1F2}\u{1F1FD}", alt_names: [] },
  { iso2: "TW", display_name: "Taiwan", flag_emoji: "\u{1F1F9}\u{1F1FC}", alt_names: [] },
]);

type RpcResult = { data: unknown; error: { message: string; code?: string } | null };

/**
 * A fake Supabase client. `rpc` answers with `rpcResult` (or throws when it is an Error); every `from(table)` chain
 * records its table and method names and resolves to `{ data: null, error: null }`.
 */
function fakeClient(rpcResult: RpcResult | Error = { data: null, error: null }) {
  const rpcCalls: { fn: string; args: unknown }[] = [];
  const fromCalls: { table: string; ops: string[] }[] = [];
  const chain = (record: { table: string; ops: string[] }): unknown =>
    new Proxy(
      {},
      {
        get(_t, prop) {
          if (prop === "then") {
            return (resolve: (v: unknown) => void) => resolve({ data: null, error: null });
          }
          return () => {
            record.ops.push(String(prop));
            return chain(record);
          };
        },
      },
    );
  const client = {
    rpc: async (fn: string, args?: unknown) => {
      rpcCalls.push({ fn, args });
      if (rpcResult instanceof Error) throw rpcResult;
      return rpcResult;
    },
    from: (table: string) => {
      const record = { table, ops: [] as string[] };
      fromCalls.push(record);
      return chain(record);
    },
  };
  return {
    client: client as unknown as SupabaseClient,
    rpcCalls,
    homesWrites: () => fromCalls.filter((c) => c.table === "user_homes"),
  };
}

function fakeEvents() {
  const rows: AppEventRow[] = [];
  const events: EventStore = { lastEvent: async () => null, insert: async (row) => void rows.push(row) };
  return { events, rows };
}

/** The onboarding store on the fake client; the profile steps around the homes save are stubbed. */
function onboardingStore(client: SupabaseClient) {
  return {
    ...supabaseOnboardingStore(client),
    readProfile: async () => null,
    setStep: async () => {},
    setDisplayName: async () => {},
  };
}

function expectOneSaveHomesCall(rpcCalls: { fn: string; args: unknown }[], codes: string[]) {
  expect(rpcCalls).toEqual([{ fn: "save_homes", args: { place_codes: codes } }]);
  // AC-05-40: no user id parameter.
  expect(JSON.stringify(rpcCalls[0].args)).not.toContain(USER);
}

describe("the onboarding store saves homes only through save_homes (AC-05-39, AC-05-40)", () => {
  it("one rpc call with the codes in order and no user id; no user_homes write", async () => {
    const fake = fakeClient();
    await supabaseOnboardingStore(fake.client).saveHomes(USER, ["TW", "JP", "MX"]);
    expectOneSaveHomesCall(fake.rpcCalls, ["TW", "JP", "MX"]);
    expect(fake.homesWrites()).toEqual([]);
  });

  it("an empty list is one rpc call with an empty array (Skip for now, removing the last home)", async () => {
    const fake = fakeClient();
    await supabaseOnboardingStore(fake.client).saveHomes(USER, []);
    expectOneSaveHomesCall(fake.rpcCalls, []);
    expect(fake.homesWrites()).toEqual([]);
  });
});

describe("onboarding step 1 writer (AC-05-39, 01 AC-01-05 to AC-01-09)", () => {
  it("Continue stores homes by one save_homes call and touches user_homes no other way", async () => {
    const fake = fakeClient();
    const { events } = fakeEvents();
    const result = await saveStep(onboardingStore(fake.client), events, USER, {
      step: 1,
      displayName: "Mei",
      homes: ["TW", "JP"],
    }, 1000);
    expect(result).toEqual({ ok: true, step: 2 });
    expectOneSaveHomesCall(fake.rpcCalls, ["TW", "JP"]);
    expect(fake.homesWrites()).toEqual([]);
  });

  it("Skip for now stores an empty list by one save_homes call", async () => {
    const fake = fakeClient();
    const { events } = fakeEvents();
    const result = await saveStep(onboardingStore(fake.client), events, USER, { step: 1, displayName: "", homes: [] }, 0);
    expect(result).toEqual({ ok: true, step: 2 });
    expectOneSaveHomesCall(fake.rpcCalls, []);
    expect(fake.homesWrites()).toEqual([]);
  });

  it("a failed save_homes call is save_failed (AC-05-35, no new copy)", async () => {
    const fake = fakeClient({ data: null, error: { message: "internal error", code: "XX000" } });
    const { events, rows } = fakeEvents();
    const result = await saveStep(onboardingStore(fake.client), events, USER, {
      step: 1,
      displayName: "Mei",
      homes: ["TW"],
    }, 1000);
    expect(result).toEqual({ ok: false, errorCode: "save_failed" });
    expect(fake.rpcCalls.map((c) => c.fn)).toEqual(["save_homes"]);
    expect(fake.homesWrites()).toEqual([]);
    expect(rows.map((r) => [r.event_name, r.props])).toEqual([
      ["onboarding_failed", { step: 1, error_code: "save_failed" }],
    ]);
  });

  it("a save_homes call that never answers (network error) is save_failed", async () => {
    const fake = fakeClient(new Error("fetch failed"));
    const { events } = fakeEvents();
    const result = await saveStep(onboardingStore(fake.client), events, USER, {
      step: 1,
      displayName: "Mei",
      homes: ["TW"],
    }, 1000);
    expect(result).toEqual({ ok: false, errorCode: "save_failed" });
    expect(fake.rpcCalls.map((c) => c.fn)).toEqual(["save_homes"]);
  });
});

describe("no app code writes user_homes except through save_homes (AC-05-39)", () => {
  it("no file under src/ chains delete, insert, update or upsert on from(\"user_homes\")", () => {
    const srcDir = join(__dirname, "..", "..");
    const offenders: string[] = [];
    for (const rel of readdirSync(srcDir, { recursive: true }) as string[]) {
      if (!/\.(ts|tsx)$/.test(rel) || /\.test\.tsx?$/.test(rel)) continue;
      const text = readFileSync(join(srcDir, rel), "utf8");
      for (const m of text.matchAll(/\.from\(\s*["'`]user_homes["'`]\s*\)/g)) {
        // The rest of the statement that starts at this .from("user_homes").
        const rest = text.slice(m.index, text.indexOf(";", m.index) + 1 || undefined);
        if (/\.(delete|insert|update|upsert)\s*\(/.test(rest)) offenders.push(`${rel}: ${rest.split("\n")[0]}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("My Taste Home screen writer (AC-05-39, AC-05-32 to AC-05-35)", () => {
  const save = (client: SupabaseClient, homes: string[], action = "add") =>
    saveMyHomes(supabaseOnboardingStore(client), fakeEvents().events, USER, { homes, action }, async () => PLACES);

  it("add, remove, Undo and reorder each store the whole list by one save_homes call", async () => {
    const steps: [string[], string][] = [
      [["JP"], "add"],
      [["JP", "MX"], "add"],
      [["MX", "JP"], "reorder"],
      [["MX"], "remove"],
      [["MX", "JP"], "undo"],
      [[], "remove"],
    ];
    for (const [homes, action] of steps) {
      const fake = fakeClient();
      expect(await save(fake.client, homes, action), `${action} ${homes.join(",")}`).toEqual({ ok: true, homes });
      expectOneSaveHomesCall(fake.rpcCalls, homes);
      expect(fake.homesWrites()).toEqual([]);
    }
  });

  it("a failed save_homes call is save_failed (AC-05-35)", async () => {
    const fake = fakeClient({ data: null, error: { message: "internal error", code: "XX000" } });
    expect(await save(fake.client, ["JP", "MX"])).toEqual({ ok: false, errorCode: "save_failed" });
    expect(fake.rpcCalls.map((c) => c.fn)).toEqual(["save_homes"]);
    expect(fake.homesWrites()).toEqual([]);
  });

  it("a save_homes call that never answers (network error) is save_failed", async () => {
    const fake = fakeClient(new Error("fetch failed"));
    expect(await save(fake.client, ["JP"])).toEqual({ ok: false, errorCode: "save_failed" });
  });
});
