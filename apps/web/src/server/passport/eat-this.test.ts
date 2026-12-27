import { beforeEach, describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { placeIndex } from "../places/places";
import {
  eatThis,
  eatThisResponse,
  getPassport,
  todaysMealsResponse,
  undoEatThis,
  undoEatThisResponse,
  type DishPlace,
  type EatThisDeps,
} from "./eat-this";
import type { MealLogStore, StampRow } from "./meal-logs";

const USER = "00000000-0000-4000-a000-00000000000a";

// Neutral examples only: JP, NL, and a made-up code XT with no flag.
const PLACES = placeIndex([
  { iso2: "JP", display_name: "Japan", flag_emoji: "\u{1F1EF}\u{1F1F5}", alt_names: [] },
  { iso2: "NL", display_name: "Netherlands", flag_emoji: "\u{1F1F3}\u{1F1F1}", alt_names: [] },
  { iso2: "XT", display_name: "Testland", flag_emoji: null, alt_names: [] },
]);

const CATALOG: Record<string, DishPlace> = {
  "EA-JP-001/ref": { countryCode: "JP", region: "East Asia" },
  "EA-JP-002/ref": { countryCode: "JP", region: "East Asia" },
  "WE-NL-001/ref": { countryCode: "NL", region: "Western Europe" },
  "XX-XT-001/ref": { countryCode: "XT", region: "Test Region" },
  "WA-00-001/ref": { countryCode: null, region: "West Africa" },
  "WE-NL-BAD/ref": { countryCode: "NL", region: "Western Europe" },
};
/** Dishes the user's rules exclude on the eat_this surface. */
const INELIGIBLE = new Set(["WE-NL-BAD/ref"]);

interface Log {
  id: string;
  dishId: string;
  source: string;
  eatenAt: string;
  undone: boolean;
  key: string | null;
}

/** An in-memory meal log store with the stamps view's semantics. */
function fakeMealLogs(): MealLogStore & { logs: Log[] } {
  const logs: Log[] = [];
  let n = 0;
  return {
    logs,
    async insert(_userId, dishId, source, idempotencyKey = null) {
      // Same semantics as the unique index on (user_id, idempotency_key): a known key returns the stored row.
      const known = idempotencyKey === null ? undefined : logs.find((l) => l.key === idempotencyKey);
      if (known) return { id: known.id, dishId: known.dishId, eatenAt: known.eatenAt, replayed: true };
      n += 1;
      const log = { id: `00000000-0000-4000-b000-${String(n).padStart(12, "0")}`, dishId, source, eatenAt: `2026-12-18T12:00:${String(n).padStart(2, "0")}.000Z`, undone: false, key: idempotencyKey };
      logs.push(log);
      return { id: log.id, dishId, eatenAt: log.eatenAt, replayed: false };
    },
    async undo(_userId, id) {
      const log = logs.find((l) => l.id === id && !l.undone);
      if (!log) return null;
      log.undone = true;
      return { id: log.id, dishId: log.dishId };
    },
    async since(_userId, sinceIso) {
      return logs
        .filter((l) => !l.undone && l.eatenAt >= sinceIso)
        .map((l) => ({ id: l.id, dishId: l.dishId, eatenAt: l.eatenAt }));
    },
    async stamps(): Promise<StampRow[]> {
      const by = new Map<string, StampRow>();
      for (const l of logs.filter((x) => !x.undone)) {
        const s = by.get(l.dishId);
        by.set(l.dishId, {
          dishId: l.dishId,
          count: (s?.count ?? 0) + 1,
          firstEatenAt: s?.firstEatenAt ?? l.eatenAt,
          lastEatenAt: l.eatenAt,
        });
      }
      return [...by.values()];
    },
  };
}

let mealLogs: ReturnType<typeof fakeMealLogs>;
let events: { name: string; props: Record<string, unknown> }[];
let deps: EatThisDeps;
let eligibleCalls: string[];
let badgeSets: string[];

beforeEach(() => {
  mealLogs = fakeMealLogs();
  events = [];
  eligibleCalls = [];
  badgeSets = [];
  deps = {
    userId: async () => USER,
    async eligibleDish(userId, dishId) {
      eligibleCalls.push(dishId);
      expect(userId).toBe(USER);
      return dishId in CATALOG && !INELIGIBLE.has(dishId) ? { dishId, ...CATALOG[dishId] } : null;
    },
    async dishPlaces(ids) {
      return new Map(ids.filter((id) => id in CATALOG).map((id) => [id, CATALOG[id]]));
    },
    places: async () => PLACES,
    mealLogs,
    async logEvent(_userId, name, props) {
      events.push({ name, props });
    },
    afterFirstBatch: async () => true,
    async setMyTasteBadge(userId) {
      badgeSets.push(userId);
    },
  };
});

/** Events other than the Today analytics pair (eat_this, eat_this_undone), for the Passport tests. */
const passportEvents = () => events.filter((e) => !e.name.startsWith("eat_this"));

const eat = (dishId: string, source: "today" | "recipe" | "swipe" | "want_to_try" = "today") =>
  eatThis(deps, USER, { dishId, source });

describe("eatThis (AC-06-01, AC-06-02)", () => {
  it("writes one meal log and creates a stamp with the meal time", async () => {
    const r = await eat("EA-JP-001/ref");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(mealLogs.logs).toHaveLength(1);
    expect(mealLogs.logs[0]).toMatchObject({ dishId: "EA-JP-001/ref", source: "today" });
    expect(r.result).toMatchObject({
      mealLogId: mealLogs.logs[0].id,
      dishId: "EA-JP-001/ref",
      eatenAt: mealLogs.logs[0].eatenAt,
      count: 1,
      newStamp: true,
      firstStamp: true,
      firstForPlace: true,
      place: { iso2: "JP", displayName: "Japan" },
      levelUp: null,
    });
    expect(passportEvents()).toEqual([
      {
        name: "stamp_created",
        props: { dish_id: "EA-JP-001/ref", place_code: "JP", first_for_place: true, count_after: 1, source: "today" },
      },
    ]);
  });

  it("a repeat meal adds no new stamp: it raises the count (x{n})", async () => {
    await eat("EA-JP-001/ref");
    const r = await eat("EA-JP-001/ref", "recipe");
    expect(r.ok && r.result).toMatchObject({ count: 2, newStamp: false, firstForPlace: false, firstStamp: false });
    const passport = await getPassport(deps, USER);
    expect(passport.stamps).toHaveLength(1);
    expect(passport.stamps[0]).toMatchObject({ dishId: "EA-JP-001/ref", count: 2 });
    expect(events.at(-1)).toMatchObject({ name: "stamp_created", props: { count_after: 2, first_for_place: false, source: "recipe" } });
  });

  it("a second dish from a stamped place is not first for that place", async () => {
    await eat("EA-JP-001/ref");
    const r = await eat("EA-JP-002/ref");
    expect(r.ok && r.result).toMatchObject({ count: 1, newStamp: true, firstForPlace: false, firstStamp: false });
  });

  it("a dish with unknown country is stamped but counts no place (AC-06-11)", async () => {
    const r = await eat("WA-00-001/ref");
    expect(r.ok && r.result).toMatchObject({ newStamp: true, firstForPlace: false, place: null });
    expect(passportEvents()[0].props).toMatchObject({ place_code: null, first_for_place: false });
    const passport = await getPassport(deps, USER);
    expect(passport.nPlaces).toBe(0);
    expect(passport.groups).toEqual([{ kind: "region", region: "West Africa", count: 1, dishIds: ["WA-00-001/ref"] }]);
  });

  it("logs level_up when the new place reaches the next level (AC-06-14)", async () => {
    await eat("EA-JP-001/ref");
    const r = await eat("WE-NL-001/ref");
    expect(r.ok && r.result).toMatchObject({ levelUp: { level: 2, name: "Taster" }, level: { level: 2 } });
    expect(passportEvents().map((e) => e.name)).toEqual(["stamp_created", "stamp_created", "level_up"]);
    expect(events.at(-1)?.props).toEqual({ level: 2 });
  });

  it("checks the dish with the eat_this eligibility surface and refuses a dish the rules exclude", async () => {
    const r = await eat("WE-NL-BAD/ref");
    expect(r).toEqual({ ok: false, error: "not_eligible" });
    expect(eligibleCalls).toEqual(["WE-NL-BAD/ref"]);
    expect(mealLogs.logs).toHaveLength(0);
    expect(events).toEqual([]);
  });

  it("refuses an unknown dish", async () => {
    expect(await eat("NOPE-1/ref")).toEqual({ ok: false, error: "not_eligible" });
    expect(mealLogs.logs).toHaveLength(0);
  });

  it("a failed event write never fails the meal", async () => {
    deps.logEvent = async () => {
      throw new Error("down");
    };
    const warn = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await eat("EA-JP-001/ref");
    expect(r.ok).toBe(true);
    expect(mealLogs.logs).toHaveLength(1);
    warn.mockRestore();
  });
});

describe("undoEatThis (AC-06-03)", () => {
  it("removing the only meal removes the stamp, the place and the level", async () => {
    await eat("EA-JP-001/ref");
    const r = await eat("WE-NL-001/ref");
    if (!r.ok) throw new Error("eat failed");
    events = [];
    const u = await undoEatThis(deps, USER, r.result.mealLogId);
    expect(u).toMatchObject({ ok: true, result: { dishId: "WE-NL-001/ref", count: 0 } });
    const passport = await getPassport(deps, USER);
    expect(passport.stamps.map((s) => s.dishId)).toEqual(["EA-JP-001/ref"]);
    expect(passport.nPlaces).toBe(1);
    expect(passport.level.level).toBe(1);
    expect(passportEvents()).toEqual([{ name: "stamp_removed", props: { dish_id: "WE-NL-001/ref", reason: "undo" } }]);
  });

  it("undoing a repeat meal lowers the count and keeps the stamp", async () => {
    await eat("EA-JP-001/ref");
    const r = await eat("EA-JP-001/ref");
    if (!r.ok) throw new Error("eat failed");
    const u = await undoEatThis(deps, USER, r.result.mealLogId);
    expect(u).toMatchObject({ ok: true, result: { count: 1 } });
    expect((await getPassport(deps, USER)).stamps[0]).toMatchObject({ count: 1 });
  });

  it("a second undo, or an unknown id, is not found and changes nothing", async () => {
    const r = await eat("EA-JP-001/ref");
    if (!r.ok) throw new Error("eat failed");
    await undoEatThis(deps, USER, r.result.mealLogId);
    events = [];
    expect(await undoEatThis(deps, USER, r.result.mealLogId)).toEqual({ ok: false, error: "not_found" });
    expect(events).toEqual([]);
  });
});

describe("route handlers", () => {
  const post = (body: unknown) =>
    new Request("http://localhost/api/eat-this", { method: "POST", body: JSON.stringify(body) });

  it("POST /api/eat-this returns the result with no-store", async () => {
    const res = await eatThisResponse(post({ dishId: "EA-JP-001/ref", source: "swipe" }), deps);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body.result).toMatchObject({ dishId: "EA-JP-001/ref", count: 1, passport: { nDishes: 1, nPlaces: 1 } });
  });

  it("rejects signed-out users, bad bodies and unknown sources", async () => {
    expect((await eatThisResponse(post({ dishId: "EA-JP-001/ref", source: "today" }), { ...deps, userId: async () => null })).status).toBe(401);
    expect((await eatThisResponse(post({ dishId: "EA-JP-001/ref", source: "share" }), deps)).status).toBe(400);
    expect((await eatThisResponse(post({ dishId: "../x", source: "today" }), deps)).status).toBe(400);
    expect((await eatThisResponse(new Request("http://localhost/api/eat-this", { method: "POST", body: "{" }), deps)).status).toBe(400);
    expect(mealLogs.logs).toHaveLength(0);
  });

  it("answers 409 for a dish the rules exclude, 503 when the store fails", async () => {
    expect((await eatThisResponse(post({ dishId: "WE-NL-BAD/ref", source: "today" }), deps)).status).toBe(409);
    deps.mealLogs = { ...mealLogs, insert: async () => Promise.reject(new Error("db down")) };
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await eatThisResponse(post({ dishId: "EA-JP-001/ref", source: "today" }), deps);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "eat_this_unavailable" });
    err.mockRestore();
  });

  it("POST /api/eat-this/undo undoes by meal log id; 404 when there is nothing to undo", async () => {
    const r = await eat("EA-JP-001/ref");
    if (!r.ok) throw new Error("eat failed");
    const undo = (body: unknown) =>
      undoEatThisResponse(new Request("http://localhost/api/eat-this/undo", { method: "POST", body: JSON.stringify(body) }), deps);
    expect((await undo({ mealLogId: "not-a-uuid" })).status).toBe(400);
    const ok = await undo({ mealLogId: r.result.mealLogId });
    expect(ok.status).toBe(200);
    expect((await ok.json()).result).toMatchObject({ dishId: "EA-JP-001/ref", count: 0, passport: { nDishes: 0 } });
    expect((await undo({ mealLogId: r.result.mealLogId })).status).toBe(404);
  });
});

describe("Eat this on Today: events, badge and today's meals (issue #70)", () => {
  const TODAY = {
    segment: "cook",
    slot: 2,
    isHomePick: true,
    tag: "taste_of_home",
    swapped: null,
    secondsSinceTodayOpen: 42,
  } as const;

  it("logs eat_this with the Today card's context and after_first_batch (02 Analytics)", async () => {
    await eatThis(deps, USER, { dishId: "EA-JP-001/ref", source: "today", today: TODAY });
    expect(events.find((e) => e.name === "eat_this")?.props).toEqual({
      dish_id: "EA-JP-001/ref",
      source: "today",
      segment: "cook",
      slot: 2,
      is_home_pick: true,
      tag: "taste_of_home",
      swapped: null,
      seconds_since_today_open: 42,
      after_first_batch: true,
    });
  });

  it("logs eat_this with null card fields outside Today", async () => {
    await eat("EA-JP-001/ref", "recipe");
    expect(events.find((e) => e.name === "eat_this")?.props).toMatchObject({
      dish_id: "EA-JP-001/ref",
      source: "recipe",
      segment: null,
      slot: null,
      seconds_since_today_open: null,
    });
  });

  it("logs eat_this_undone with the dish id on Undo", async () => {
    const r = await eat("EA-JP-001/ref");
    if (!r.ok) throw new Error("eat failed");
    await undoEatThis(deps, USER, r.result.mealLogId);
    expect(events.filter((e) => e.name === "eat_this_undone")).toEqual([
      { name: "eat_this_undone", props: { dish_id: "EA-JP-001/ref" } },
    ]);
  });

  it("sets the My Taste badge for a new stamp only (AC-06-05)", async () => {
    await eat("EA-JP-001/ref");
    expect(badgeSets).toEqual([USER]);
    await eat("EA-JP-001/ref");
    expect(badgeSets).toEqual([USER]);
  });

  it("a failed badge write never fails the meal", async () => {
    deps.setMyTasteBadge = async () => {
      throw new Error("down");
    };
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await eat("EA-JP-001/ref")).ok).toBe(true);
    err.mockRestore();
  });

  it("an ineligible dish writes no event and sets no badge", async () => {
    await eat("WE-NL-BAD/ref");
    expect(events).toEqual([]);
    expect(badgeSets).toEqual([]);
  });

  const post = (body: unknown) =>
    new Request("http://localhost/api/eat-this", { method: "POST", body: JSON.stringify(body) });

  it("POST accepts a Today context and refuses a malformed one", async () => {
    expect((await eatThisResponse(post({ dishId: "EA-JP-001/ref", source: "today", today: TODAY }), deps)).status).toBe(200);
    for (const bad of [
      { ...TODAY, segment: "out" },
      { ...TODAY, slot: 9 },
      { ...TODAY, tag: "house special" },
      { ...TODAY, secondsSinceTodayOpen: -1 },
      { ...TODAY, isHomePick: "yes" },
      "today",
    ]) {
      expect((await eatThisResponse(post({ dishId: "EA-JP-002/ref", source: "today", today: bad }), deps)).status).toBe(400);
    }
    expect(mealLogs.logs.map((l) => l.dishId)).toEqual(["EA-JP-001/ref"]);
  });

  const get = (query: string) => new Request(`http://localhost/api/eat-this${query}`);

  it("GET /api/eat-this?since= lists the meals since the local day started, without undone ones (AC-02-23)", async () => {
    const a = await eat("EA-JP-001/ref");
    const b = await eat("WE-NL-001/ref");
    if (!a.ok || !b.ok) throw new Error("eat failed");
    await undoEatThis(deps, USER, b.result.mealLogId);
    const res = await todaysMealsResponse(get(`?since=${encodeURIComponent("2026-12-18T00:00:00.000Z")}`), deps);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      meals: [{ mealLogId: a.result.mealLogId, dishId: "EA-JP-001/ref", eatenAt: a.result.eatenAt }],
    });
    const later = await todaysMealsResponse(get(`?since=${encodeURIComponent("2026-12-19T00:00:00.000Z")}`), deps);
    expect(await later.json()).toEqual({ meals: [] });
  });

  it("GET refuses signed-out users and a missing or bad since", async () => {
    const signedOut = { ...deps, userId: async () => null };
    expect((await todaysMealsResponse(get("?since=2026-12-18T00:00:00.000Z"), signedOut)).status).toBe(401);
    expect((await todaysMealsResponse(get(""), deps)).status).toBe(400);
    expect((await todaysMealsResponse(get("?since=yesterday"), deps)).status).toBe(400);
  });
});

describe("idempotency key (issue #193; AC-02-23, AC-02-24, AC-06-04)", () => {
  const TAP_ID = "3f1c2a4e-5b6d-4e7f-8a9b-0c1d2e3f4a5b";
  const OTHER_TAP_ID = "9a8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d";
  const post = (body: unknown) =>
    new Request("http://localhost/api/eat-this", { method: "POST", body: JSON.stringify(body) });

  it("a retry with the same key writes nothing new and answers with the first result", async () => {
    const first = await eatThis(deps, USER, { dishId: "EA-JP-001/ref", source: "today", idempotencyKey: TAP_ID });
    const eventsAfterFirst = events.length;
    const badgesAfterFirst = badgeSets.length;
    const retry = await eatThis(deps, USER, { dishId: "EA-JP-001/ref", source: "today", idempotencyKey: TAP_ID });
    expect(mealLogs.logs).toHaveLength(1);
    expect(retry).toEqual(first);
    expect(retry.ok && retry.result).toMatchObject({ count: 1, newStamp: true, firstStamp: true, firstForPlace: true });
    // No second eat_this / stamp_created event and no second badge write.
    expect(events).toHaveLength(eventsAfterFirst);
    expect(badgeSets).toHaveLength(badgesAfterFirst);
  });

  it("a retry answers with the first result even when it names another dish", async () => {
    const first = await eatThis(deps, USER, { dishId: "EA-JP-001/ref", source: "today", idempotencyKey: TAP_ID });
    const retry = await eatThis(deps, USER, { dishId: "WE-NL-001/ref", source: "today", idempotencyKey: TAP_ID });
    expect(mealLogs.logs).toHaveLength(1);
    expect(retry).toEqual(first);
  });

  it("a new key, or no key, logs a new meal", async () => {
    await eatThis(deps, USER, { dishId: "EA-JP-001/ref", source: "today", idempotencyKey: TAP_ID });
    const second = await eatThis(deps, USER, { dishId: "EA-JP-001/ref", source: "today", idempotencyKey: OTHER_TAP_ID });
    await eatThis(deps, USER, { dishId: "EA-JP-001/ref", source: "today" });
    expect(mealLogs.logs).toHaveLength(3);
    expect(second.ok && second.result).toMatchObject({ count: 2, newStamp: false });
  });

  it("POST passes the key on; a repeat returns the same meal log id", async () => {
    const a = await (await eatThisResponse(post({ dishId: "EA-JP-001/ref", source: "today", idempotencyKey: TAP_ID }), deps)).json();
    const b = await (await eatThisResponse(post({ dishId: "EA-JP-001/ref", source: "today", idempotencyKey: TAP_ID }), deps)).json();
    expect(b.result.mealLogId).toBe(a.result.mealLogId);
    expect(b).toEqual(a);
    expect(mealLogs.logs).toHaveLength(1);
    expect(mealLogs.logs[0].key).toBe(TAP_ID);
  });

  it("POST refuses a key that is not a uuid", async () => {
    for (const idempotencyKey of ["", "abc", 42, `${USER}:EA-JP-001/ref`]) {
      const res = await eatThisResponse(post({ dishId: "EA-JP-001/ref", source: "today", idempotencyKey }), deps);
      expect(res.status).toBe(400);
    }
    expect(mealLogs.logs).toHaveLength(0);
  });
});

/**
 * Issue #230 (06 AC-06-15, 05 AC-05-04, AC-09-10): the level-up toast's Share sends the identity-card text. The eat
 * answer carries it as `levelUp.shareText`, built by identityShareText (src/features/my-taste/share.ts) from the
 * identity card's tags (the first CARD_TAGS visible taste-profile tags, AC-05-01) and the new level, and nothing else.
 * Interface expected: EatThisDeps gains `identityTags(userId): Promise<readonly string[]>`.
 */
describe("level-up share text (issue #230; AC-06-15, AC-05-04)", () => {
  const withTags = (tags: readonly string[]) => {
    (deps as unknown as { identityTags: (u: string) => Promise<readonly string[]> }).identityTags = async (u) => {
      expect(u).toBe(USER);
      return tags;
    };
  };

  it("a level-up carries the identity share text of the new level", async () => {
    withTags(["Hot & sour broth", "Crispy & sauced"]);
    await eat("EA-JP-001/ref");
    const r = await eat("WE-NL-001/ref");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.result.levelUp).toEqual({
      level: 2,
      name: "Taster",
      shareText: "My taste: Hot & sour broth, Crispy & sauced. Level 2 · Taster on Flavor Hunter.",
    });
  });

  it("with no tag the text has no tag part; never more than two tags", async () => {
    withTags([]);
    await eat("EA-JP-001/ref");
    const r = await eat("WE-NL-001/ref");
    expect(r.ok && r.result.levelUp).toMatchObject({ shareText: "Level 2 · Taster on Flavor Hunter." });

    mealLogs = fakeMealLogs();
    deps.mealLogs = mealLogs;
    withTags(["A tag", "B tag", "C tag"]);
    await eat("EA-JP-001/ref");
    const r2 = await eat("WE-NL-001/ref");
    expect(r2.ok && r2.result.levelUp).toMatchObject({ shareText: "My taste: A tag, B tag. Level 2 · Taster on Flavor Hunter." });
  });

  it("the share text holds nothing else about the user: no place, dish, id or count", async () => {
    withTags(["Hot & sour broth"]);
    await eat("EA-JP-001/ref");
    const r = await eat("WE-NL-001/ref");
    const text = (r.ok && (r.result.levelUp as { shareText?: string } | null)?.shareText) || "";
    expect(text).toBe("My taste: Hot & sour broth. Level 2 · Taster on Flavor Hunter.");
    for (const leak of ["Netherlands", "Japan", "NL", "JP", "WE-NL-001", USER]) expect(text).not.toContain(leak);
  });

  it("no level-up: levelUp stays null (no share)", async () => {
    withTags(["Hot & sour broth"]);
    const r = await eat("EA-JP-001/ref");
    expect(r.ok && r.result.levelUp).toBeNull();
  });

  it("a failed tag read never fails the meal", async () => {
    (deps as unknown as { identityTags: () => Promise<never> }).identityTags = async () => {
      throw new Error("down");
    };
    const warn = vi.spyOn(console, "error").mockImplementation(() => {});
    await eat("EA-JP-001/ref");
    const r = await eat("WE-NL-001/ref");
    expect(r.ok).toBe(true);
    expect(mealLogs.logs).toHaveLength(2);
    warn.mockRestore();
  });
});
