/**
 * Issue #90 (AC-05-17, AC-05-18, AC-05-22): the ledger lists read from standing signals through `listsOf`, newest
 * first, with each row's source, and the `ledger_list_opened` event.
 */
import { describe, expect, it, vi } from "vitest";

import { makeDish, makeRules } from "../../engine/eligibility/test-fixtures";
import { DEFAULT_ENGINE_CONFIG } from "../../engine/profile/config";
import type { ProfileSignal, SignalKind, SignalSource } from "../../engine/profile/types";
import { DIETARY_RULES, type Dish, type UserRules } from "../../engine/types";
import type { EligibilityDeps } from "../eligibility/service";
import { placeIndex } from "../places/places";
import {
  ledgerEntries,
  loadLedgerCounts,
  loadLedgerList,
  openLedgerList,
  type LedgerDeps,
  type LedgerDish,
} from "./ledger";

vi.mock("server-only", () => ({}));

let n = 0;
function signal(
  kind: SignalKind,
  dishId: string,
  source: SignalSource,
  createdAt: string,
  undoneAt: string | null = null,
): ProfileSignal {
  n += 1;
  return { id: `s${String(n).padStart(3, "0")}`, kind, dishId, source, createdAt, undoneAt };
}

const DISHES: Record<string, LedgerDish> = {
  "d-jp": { name: "Test ramen", countryCode: "JP", region: "East Asia" },
  "d-nl": { name: "Test stew", countryCode: "NL", region: "Western Europe" },
  "d-xt": { name: "Test pie", countryCode: "XT", region: "Testregion" },
  "d-none": { name: "Test flatbread", countryCode: null, region: "Testregion" },
};

/** The real getEligibleDishes runs over this in-memory catalog (the user is always "u1"). */
function eligibilityOf(catalog: readonly Dish[], rules: UserRules = makeRules()): EligibilityDeps {
  return {
    sessionUserId: async () => "u1",
    userRules: async () => rules,
    catalog: async () => ({
      engineVersion: "test-v1",
      engineConfig: DEFAULT_ENGINE_CONFIG,
      dishes: catalog,
      dishById: new Map(catalog.map((d) => [d.dishId, d])),
      regionPriors: [],
      loadMs: 1,
    }),
    events: { lastEvent: async () => null, insert: async () => {} },
  };
}

const CATALOG = Object.entries(DISHES).map(([dishId, d]) =>
  makeDish({ dishId, canonicalName: d.name, countryCode: d.countryCode, region: d.region }),
);

function deps(signals: ProfileSignal[], over: Partial<LedgerDeps> = {}): LedgerDeps {
  return {
    eligibility: eligibilityOf(CATALOG),
    signals: async () => signals,
    dishes: async (ids) => new Map(ids.filter((id) => id in DISHES).map((id) => [id, DISHES[id]])),
    places: async () =>
      placeIndex([
        { iso2: "JP", display_name: "Japan", flag_emoji: "\u{1F1EF}\u{1F1F5}", alt_names: [] },
        { iso2: "NL", display_name: "Netherlands", flag_emoji: "\u{1F1F3}\u{1F1F1}", alt_names: [] },
        { iso2: "XT", display_name: "Testland", flag_emoji: null, alt_names: [] },
      ]),
    logEvent: vi.fn(async () => {}),
    ...over,
  };
}

describe("ledgerEntries", () => {
  it("sorts each list newest first and gives each row the source of its newest qualifying signal", () => {
    const lists = ledgerEntries([
      signal("positive", "d-jp", "swipe", "2026-12-01T10:00:00.000Z"),
      signal("positive", "d-nl", "card", "2026-12-03T10:00:00.000Z"),
      signal("positive", "d-jp", "card", "2026-12-04T10:00:00.000Z"),
      signal("negative", "d-xt", "feedback", "2026-12-02T10:00:00.000Z"),
    ]);
    expect(lists.want_to_try).toEqual([
      { dishId: "d-jp", at: "2026-12-04T10:00:00.000Z", source: "today" },
      { dishId: "d-nl", at: "2026-12-03T10:00:00.000Z", source: "today" },
    ]);
    expect(lists.not_for_me).toEqual([{ dishId: "d-xt", at: "2026-12-02T10:00:00.000Z", source: "feedback" }]);
    expect(lists.loved).toEqual([]);
  });

  it("names Swipe, Today and feedback as sources", () => {
    const lists = ledgerEntries([
      signal("negative", "d-jp", "swipe", "2026-12-01T10:00:00.000Z"),
      signal("negative", "d-nl", "card", "2026-12-02T10:00:00.000Z"),
      signal("negative", "d-xt", "feedback", "2026-12-03T10:00:00.000Z"),
    ]);
    expect(lists.not_for_me.map((e) => e.source)).toEqual(["feedback", "today", "swipe"]);
  });

  it("takes a Loved dish off Want to try (the feedback rule in listsOf) and ignores undone signals", () => {
    const lists = ledgerEntries([
      signal("positive", "d-jp", "swipe", "2026-12-01T10:00:00.000Z"),
      signal("positive", "d-jp", "feedback", "2026-12-05T10:00:00.000Z"),
      signal("positive", "d-nl", "swipe", "2026-12-02T10:00:00.000Z", "2026-12-02T11:00:00.000Z"),
    ]);
    expect(lists.loved.map((e) => e.dishId)).toEqual(["d-jp"]);
    expect(lists.want_to_try).toEqual([]);
  });

  it("puts a dish back on Want to try when its Loved answer is undone", () => {
    const lists = ledgerEntries([
      signal("positive", "d-jp", "swipe", "2026-12-01T10:00:00.000Z"),
      signal("positive", "d-jp", "feedback", "2026-12-05T10:00:00.000Z", "2026-12-05T10:01:00.000Z"),
    ]);
    expect(lists.loved).toEqual([]);
    expect(lists.want_to_try).toEqual([{ dishId: "d-jp", at: "2026-12-01T10:00:00.000Z", source: "swipe" }]);
  });

  it("dates a Not for me row by its negative signal, not by earlier positives", () => {
    const lists = ledgerEntries([
      signal("negative", "d-jp", "card", "2026-12-03T10:00:00.000Z"),
      signal("positive", "d-jp", "swipe", "2026-12-06T10:00:00.000Z"),
    ]);
    expect(lists.not_for_me).toEqual([{ dishId: "d-jp", at: "2026-12-03T10:00:00.000Z", source: "today" }]);
    expect(lists.want_to_try).toEqual([]);
  });
});

describe("loadLedgerCounts (AC-05-17)", () => {
  it("counts the rows each list shows, leaving out dishes no longer in the catalog", async () => {
    const counts = await loadLedgerCounts(
      deps([
        signal("positive", "d-jp", "feedback", "2026-12-01T10:00:00.000Z"),
        signal("positive", "d-nl", "swipe", "2026-12-02T10:00:00.000Z"),
        signal("positive", "gone", "swipe", "2026-12-03T10:00:00.000Z"),
        signal("negative", "d-xt", "card", "2026-12-04T10:00:00.000Z"),
      ]),
      "u1",
    );
    expect(counts).toEqual({ loved: 1, want_to_try: 1, not_for_me: 1 });
  });

  it("is zero everywhere for a new user", async () => {
    expect(await loadLedgerCounts(deps([]), "u1")).toEqual({ loved: 0, want_to_try: 0, not_for_me: 0 });
  });
});

describe("loadLedgerList (AC-05-18)", () => {
  it("returns rows with name, place and flag from the places table, tile hue, date and source", async () => {
    const rows = await loadLedgerList(
      deps([
        signal("positive", "d-jp", "swipe", "2026-12-01T10:00:00.000Z"),
        signal("positive", "d-xt", "card", "2026-12-02T10:00:00.000Z"),
        signal("positive", "d-none", "card", "2026-12-03T10:00:00.000Z"),
        signal("positive", "gone", "card", "2026-12-04T10:00:00.000Z"),
      ]),
      "u1",
      "want_to_try",
    );
    expect(rows.map((r) => [r.dishId, r.name, r.place, r.at, r.source])).toEqual([
      ["d-none", "Test flatbread", { name: "Testregion", flag: null }, "2026-12-03T10:00:00.000Z", "today"],
      ["d-xt", "Test pie", { name: "Testland", flag: null }, "2026-12-02T10:00:00.000Z", "today"],
      ["d-jp", "Test ramen", { name: "Japan", flag: "\u{1F1EF}\u{1F1F5}" }, "2026-12-01T10:00:00.000Z", "swipe"],
    ]);
    for (const r of rows) expect(r.tileHue).toBeGreaterThanOrEqual(0);
  });

  it("gives Loved and Want to try rows the dish card for their actions; Not for me rows get none (AC-05-19, -20)", async () => {
    const signals = [
      signal("positive", "d-jp", "feedback", "2026-12-01T10:00:00.000Z"),
      signal("positive", "d-nl", "swipe", "2026-12-02T10:00:00.000Z"),
      signal("negative", "d-xt", "card", "2026-12-03T10:00:00.000Z"),
    ];
    const [loved] = await loadLedgerList(deps(signals), "u1", "loved");
    expect(loved.card?.dishId).toBe("d-jp");
    expect(loved.card?.card.name).toBe("Test ramen");
    const [want] = await loadLedgerList(deps(signals), "u1", "want_to_try");
    expect(want.card?.dishId).toBe("d-nl");
    const eligibility = eligibilityOf(CATALOG);
    const catalog = vi.spyOn(eligibility, "catalog");
    const [notForMe] = await loadLedgerList(deps(signals, { eligibility }), "u1", "not_for_me");
    expect(notForMe.card).toBeNull();
    expect(catalog).not.toHaveBeenCalled();
  });

  it.each(DIETARY_RULES)(
    "keeps a row that breaks %s or is unknown for it as history, with no card, so it offers no Cook or Eat this",
    async (rule) => {
      const catalog = [
        makeDish({ dishId: "SAFE/ref", canonicalName: "Safe" }),
        makeDish({ dishId: "BREAKS/ref", canonicalName: "Breaks", dietary: { [rule]: "not_compatible" } }),
        makeDish({ dishId: "UNKNOWN/ref", canonicalName: "Unknown", dietary: { [rule]: "unknown" } }),
      ];
      const names = new Map(catalog.map((d): [string, LedgerDish] => [d.dishId, { name: d.canonicalName, countryCode: null, region: "R" }]));
      const signals = ["SAFE/ref", "BREAKS/ref", "UNKNOWN/ref"].flatMap((id, i) => [
        signal("positive", id, "swipe", `2026-12-0${i + 1}T10:00:00.000Z`),
        signal("positive", id, "feedback", `2026-12-0${i + 1}T11:00:00.000Z`),
      ]);
      const d = deps(signals, { eligibility: eligibilityOf(catalog, makeRules([rule])), dishes: async () => names });

      const rows = await loadLedgerList(d, "u1", "loved");

      expect(rows.map((r) => [r.dishId, r.card?.dishId ?? null])).toEqual([
        ["UNKNOWN/ref", null],
        ["BREAKS/ref", null],
        ["SAFE/ref", "SAFE/ref"],
      ]);
    },
  );

  it("still shows the rows, without actions, when the eligible dishes cannot be read (fails closed)", async () => {
    const eligibility = eligibilityOf(CATALOG);
    eligibility.userRules = async () => {
      throw new Error("down");
    };
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const rows = await loadLedgerList(
      deps([signal("positive", "d-jp", "swipe", "2026-12-01T10:00:00.000Z")], { eligibility }),
      "u1",
      "want_to_try",
    );
    error.mockRestore();
    expect(rows.map((r) => [r.dishId, r.card])).toEqual([["d-jp", null]]);
  });

  it("does not read the catalog when the list is empty", async () => {
    const dishes = vi.fn(async () => new Map<string, LedgerDish>());
    expect(await loadLedgerList(deps([], { dishes }), "u1", "loved")).toEqual([]);
    expect(dishes).not.toHaveBeenCalled();
  });
});

describe("openLedgerList", () => {
  it("logs ledger_list_opened with the list", async () => {
    const d = deps([]);
    await openLedgerList(d, "u1", "not_for_me");
    expect(d.logEvent).toHaveBeenCalledWith("u1", "ledger_list_opened", { list: "not_for_me" });
  });

  it("never fails when the event is lost", async () => {
    const d = deps([], {
      logEvent: async () => {
        throw new Error("down");
      },
    });
    await expect(openLedgerList(d, "u1", "loved")).resolves.toBeUndefined();
  });
});

/**
 * AC-05-17 (revised 2026-12-26): onboarding favourites on Liked are display only. The row view carries
 * `favourite: true` (the list screen shows the "Favourite" caption for it in place of the date) and no star; a
 * favourite gets an action card only through getEligibleDishes, like every Liked row (CLAUDE.md hard rule).
 */
describe("loadLedgerList: onboarding favourites on Liked (AC-05-17 revised 2026-12-26)", () => {
  const lists =
    (loved: { dishId: string; at: string; crave: boolean; favourite?: boolean }[]) =>
    async () => ({
      loved: loved.map((e) => ({ ...e, source: "my_taste" as const })),
      want_to_try: [],
      not_for_me: [],
    });

  it("passes favourite: true through to the row, with no star", async () => {
    const rows = await loadLedgerList(
      deps([], {
        lists: lists([
          { dishId: "d-jp", at: "2026-12-03T10:00:00.000Z", crave: true },
          { dishId: "d-xt", at: "2026-12-02T10:00:00.000Z", crave: false, favourite: true },
          { dishId: "d-nl", at: "2026-12-01T10:00:00.000Z", crave: false },
        ]),
      }),
      "u1",
      "loved",
    );
    expect(rows.map((r) => [r.dishId, r.crave, Boolean((r as { favourite?: boolean }).favourite)])).toEqual([
      ["d-jp", true, false],
      ["d-xt", false, true],
      ["d-nl", false, false],
    ]);
  });

  it.each(DIETARY_RULES)("a favourite that breaks %s or is unknown for it gets no card (no Cook, no detail)", async (rule) => {
    const catalog = [
      makeDish({ dishId: "SAFE/ref", canonicalName: "Safe" }),
      makeDish({ dishId: "BREAKS/ref", canonicalName: "Breaks", dietary: { [rule]: "not_compatible" } }),
      makeDish({ dishId: "UNKNOWN/ref", canonicalName: "Unknown", dietary: { [rule]: "unknown" } }),
    ];
    const names = new Map(catalog.map((d): [string, LedgerDish] => [d.dishId, { name: d.canonicalName, countryCode: null, region: "R" }]));
    const d = deps([], {
      eligibility: eligibilityOf(catalog, makeRules([rule])),
      dishes: async () => names,
      lists: lists(
        ["UNKNOWN/ref", "BREAKS/ref", "SAFE/ref"].map((dishId, i) => ({
          dishId,
          at: `2026-12-0${3 - i}T10:00:00.000Z`,
          crave: false,
          favourite: true,
        })),
      ),
    });
    const rows = await loadLedgerList(d, "u1", "loved");
    expect(rows.map((r) => [r.dishId, r.card?.dishId ?? null, Boolean((r as { favourite?: boolean }).favourite)])).toEqual([
      ["UNKNOWN/ref", null, true],
      ["BREAKS/ref", null, true],
      ["SAFE/ref", "SAFE/ref", true],
    ]);
  });
});
