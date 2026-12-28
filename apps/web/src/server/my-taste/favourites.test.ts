/**
 * Issue #309: editing onboarding favourites from My Taste on the server (docs/features/05-my-taste.md AC-05-41,
 * AC-05-42, AC-05-43 [privacy], the `favourites_changed` event row; 01 AC-01-15, AC-01-16). Written before the code
 * (test writer, issue #309).
 *
 * Interface these tests expect from src/server/my-taste/favourites.ts (new module, "server-only"):
 *   type FavouriteSlot = { position: number; favourite: { dishId: string } | { customDishId: string } }
 *   interface MyFavouritesStore {                       // user_favourites only, one row per call
 *     getFavouriteRows(userId): Promise<FavouriteSlot[]>;          // in position order, gaps allowed
 *     insertFavouriteRow(userId, position: number, favourite): Promise<void>;   // one insert
 *     deleteFavouriteRow(userId, position: number, favourite): Promise<boolean>; // one delete of that position
 *       only while it still holds that favourite (dish_id or custom_dish_id); false = already gone (round 2)
 *   }
 *   saveMyFavourite(store: MyFavouritesStore, events: EventStore, userId: string, raw: unknown)
 *     : Promise<{ ok: true; favourites: FavouriteSlot[] } | { ok: false; errorCode: "invalid_input" | "save_failed" }>
 *     raw = { action: "add", favourite }                  -> lowest free position 1..3
 *         | { action: "remove", favourite }               -> deletes the row holding that favourite
 *         | { action: "undo", favourite, position }       -> puts it back at its old position
 *     `favourites` in the result is the stored list after the change, in position order.
 *     Logs favourites_changed { action, source: "catalog" | "lookup", n_favourites } (no dish id); a lost event
 *     never fails the save.
 *   loadMyFavourites(deps: { slots(userId): Promise<FavouriteSlot[]>;
 *                            cards(userId, favourites): Promise<(FavouriteCard | null)[]> }, userId)
 *     : Promise<(FavouriteCard & { position: number })[]>   // position order; a row with no card is left out
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import type { FavouriteCard } from "../../features/onboarding/favourites/card";
import type { AppEventRow, EventStore } from "../events/log-event";
import { loadMyFavourites, saveMyFavourite } from "./favourites";

const USER = "00000000-0000-4000-a000-000000000309";
const CUSTOM = "3a0f5f1e-7d55-4c1e-9b8e-000000000309";

type Fav = { dishId: string } | { customDishId: string };
type Slot = { position: number; favourite: Fav };

/**
 * An in-memory user_favourites store. Any other method (saveFavourites, answers, lists, meals, stamps, snapshots,
 * custom dish deletes) throws and is recorded, so an edit that touches anything else fails the test (AC-05-42).
 */
const favKey = (f: Fav) => ("dishId" in f ? `d:${f.dishId}` : `c:${f.customDishId}`);

function fakeStore(initial: Slot[] = [], { failWrite = false, staleRead }: { failWrite?: boolean; staleRead?: Slot[] } = {}) {
  let rows = initial.map((r) => ({ ...r }));
  const writes: string[] = [];
  const deletes: { position: number; favourite: Fav | undefined }[] = [];
  const otherCalls: string[] = [];
  const base = {
    async getFavouriteRows() {
      // staleRead: what an earlier read saw before another device changed the rows (round 2 race).
      const seen = staleRead ?? rows;
      return [...seen].sort((a, b) => a.position - b.position).map((r) => ({ ...r }));
    },
    async insertFavouriteRow(_userId: string, position: number, favourite: Fav) {
      if (failWrite) throw new Error("db down");
      if (rows.some((r) => r.position === position)) throw new Error("position taken");
      writes.push(`insert ${position}`);
      rows.push({ position, favourite });
    },
    /** As the store must: deletes the position only while it holds that favourite (a delete with no favourite
     * deletes by position alone, as the code before round 2 did). True when a row was deleted. */
    async deleteFavouriteRow(_userId: string, position: number, favourite?: Fav) {
      if (failWrite) throw new Error("db down");
      writes.push(`delete ${position}`);
      deletes.push({ position, favourite });
      const before = rows.length;
      rows = rows.filter((r) => !(r.position === position && (favourite === undefined || favKey(r.favourite) === favKey(favourite))));
      return rows.length < before;
    },
  };
  const store = new Proxy(base, {
    get(target, prop, receiver) {
      if (prop in target) return Reflect.get(target, prop, receiver);
      if (typeof prop === "string" && prop !== "then") {
        otherCalls.push(prop);
        return () => {
          throw new Error(`favourite edit touched ${prop}`);
        };
      }
      return undefined;
    },
  });
  return { store, writes, deletes, otherCalls, current: () => [...rows].sort((a, b) => a.position - b.position) };
}

function fakeEvents(fail = false) {
  const rows: AppEventRow[] = [];
  const events: EventStore = {
    async lastEvent() {
      return null;
    },
    async insert(row) {
      if (fail) throw new Error("events down");
      rows.push(row);
    },
  };
  return { events, rows };
}

const save = (store: unknown, events: EventStore, raw: unknown) => saveMyFavourite(store as never, events, USER, raw);

const A: Slot = { position: 1, favourite: { dishId: "T-A/ref" } };
const B: Slot = { position: 2, favourite: { dishId: "T-B/ref" } };
const C: Slot = { position: 3, favourite: { dishId: "T-C/ref" } };
const L: Slot = { position: 2, favourite: { customDishId: CUSTOM } };

describe("saveMyFavourite: add (AC-05-41, AC-05-42)", () => {
  it("takes the lowest free position, with one insert and nothing else", async () => {
    const s = fakeStore([A, C]);
    const r = await save(s.store, fakeEvents().events, { action: "add", favourite: { dishId: "T-B/ref" } });
    expect(r).toEqual({ ok: true, favourites: [A, { position: 2, favourite: { dishId: "T-B/ref" } }, C] });
    expect(s.writes).toEqual(["insert 2"]);
    expect(s.otherCalls).toEqual([]);
  });

  it("from no favourites, the first add takes position 1", async () => {
    const s = fakeStore([]);
    const r = await save(s.store, fakeEvents().events, { action: "add", favourite: { dishId: "T-A/ref" } });
    expect(r).toEqual({ ok: true, favourites: [A] });
  });

  it("adds a looked-up dish by its custom dish id", async () => {
    const s = fakeStore([A]);
    const r = await save(s.store, fakeEvents().events, { action: "add", favourite: { customDishId: CUSTOM } });
    expect(r).toEqual({ ok: true, favourites: [A, L] });
  });

  it("refuses a 4th favourite: 0 to 3 kept (MAX_FAVOURITES), nothing written", async () => {
    const s = fakeStore([A, B, C]);
    const r = await save(s.store, fakeEvents().events, { action: "add", favourite: { dishId: "T-D/ref" } });
    expect(r).toEqual({ ok: false, errorCode: "invalid_input" });
    expect(s.writes).toEqual([]);
  });

  it("never stores a dish twice: adding a dish already a favourite is refused, nothing written", async () => {
    const s = fakeStore([A, B]);
    const r = await save(s.store, fakeEvents().events, { action: "add", favourite: { dishId: "T-A/ref" } });
    expect(r).toEqual({ ok: false, errorCode: "invalid_input" });
    expect(s.writes).toEqual([]);
  });

  it.each([
    ["not an object", "T-A/ref"],
    ["unknown action", { action: "replace", favourite: { dishId: "T-A/ref" } }],
    ["no favourite", { action: "add" }],
    ["bad dish id", { action: "add", favourite: { dishId: "../../etc" } }],
    ["bad custom id", { action: "add", favourite: { customDishId: "not-a-uuid" } }],
  ])("refuses bad input (%s) and writes nothing", async (_label, raw) => {
    const s = fakeStore([A]);
    expect(await save(s.store, fakeEvents().events, raw)).toEqual({ ok: false, errorCode: "invalid_input" });
    expect(s.writes).toEqual([]);
  });
});

describe("saveMyFavourite: remove and Undo (AC-05-42)", () => {
  it("remove deletes only that favourite's row (one delete); positions may then have a gap", async () => {
    const s = fakeStore([A, B, C]);
    const r = await save(s.store, fakeEvents().events, { action: "remove", favourite: { dishId: "T-B/ref" } });
    expect(r).toEqual({ ok: true, favourites: [A, C] });
    expect(s.writes).toEqual(["delete 2"]);
    expect(s.otherCalls).toEqual([]);
  });

  it("removing the last favourite is allowed (0 kept)", async () => {
    const s = fakeStore([A]);
    const r = await save(s.store, fakeEvents().events, { action: "remove", favourite: { dishId: "T-A/ref" } });
    expect(r).toEqual({ ok: true, favourites: [] });
  });

  it("removing a looked-up favourite deletes the favourite row only: its custom_dishes row is kept", async () => {
    const s = fakeStore([A, L]);
    const r = await save(s.store, fakeEvents().events, { action: "remove", favourite: { customDishId: CUSTOM } });
    expect(r).toEqual({ ok: true, favourites: [A] });
    expect(s.writes).toEqual(["delete 2"]);
    // A custom dish delete would have gone through another store method and been recorded here.
    expect(s.otherCalls).toEqual([]);
  });

  it("Undo puts the favourite back at its old position (one insert)", async () => {
    const s = fakeStore([A, C]);
    const r = await save(s.store, fakeEvents().events, {
      action: "undo",
      favourite: { dishId: "T-B/ref" },
      position: 2,
    });
    expect(r).toEqual({ ok: true, favourites: [A, B, C] });
    expect(s.writes).toEqual(["insert 2"]);
  });

  it("a failed write stores nothing and answers save_failed (the screen reverts)", async () => {
    const s = fakeStore([A, B], { failWrite: true });
    const r = await save(s.store, fakeEvents().events, { action: "remove", favourite: { dishId: "T-A/ref" } });
    expect(r).toEqual({ ok: false, errorCode: "save_failed" });
    expect(s.current()).toEqual([A, B]);
  });
});

describe("favourites_changed (05 Analytics)", () => {
  it("logs action, source and n_favourites after the change; no dish id", async () => {
    const s = fakeStore([A]);
    const { events, rows } = fakeEvents();
    await save(s.store, events, { action: "add", favourite: { customDishId: CUSTOM } });
    await save(s.store, events, { action: "remove", favourite: { dishId: "T-A/ref" } });
    await save(s.store, events, { action: "undo", favourite: { dishId: "T-A/ref" }, position: 1 });
    expect(rows.map((r) => [r.event_name, r.props])).toEqual([
      ["favourites_changed", { action: "add", source: "lookup", n_favourites: 2 }],
      ["favourites_changed", { action: "remove", source: "catalog", n_favourites: 1 }],
      ["favourites_changed", { action: "undo", source: "catalog", n_favourites: 2 }],
    ]);
    for (const r of rows) {
      expect(JSON.stringify(r.props)).not.toContain("T-A/ref");
      expect(JSON.stringify(r.props)).not.toContain(CUSTOM);
    }
  });

  it("a lost event never fails the save", async () => {
    const s = fakeStore([]);
    const r = await save(s.store, fakeEvents(true).events, { action: "add", favourite: { dishId: "T-A/ref" } });
    expect(r).toEqual({ ok: true, favourites: [A] });
  });

  it("a refused change logs nothing", async () => {
    const s = fakeStore([A, B, C]);
    const { events, rows } = fakeEvents();
    await save(s.store, events, { action: "add", favourite: { dishId: "T-A/ref" } });
    expect(rows).toEqual([]);
  });
});

describe("loadMyFavourites (AC-05-43 data source)", () => {
  const card = (favourite: Fav, name: string): FavouriteCard => ({
    favourite,
    name,
    variantLabel: null,
    place: null,
    tileHue: 10,
    words: [],
  });

  it("orders by position (gaps allowed) and every row has a position and a name", async () => {
    const slots: Slot[] = [
      { position: 3, favourite: { dishId: "T-C/ref" } },
      { position: 1, favourite: { customDishId: CUSTOM } },
    ];
    const rows = await loadMyFavourites(
      {
        slots: async () => slots,
        cards: async (_u: string, favs: readonly Fav[]) =>
          favs.map((f) => card(f, "dishId" in f ? "Catalog C" : "My lookup")),
      },
      USER,
    );
    expect(rows.map((r) => [r.position, r.name])).toEqual([
      [1, "My lookup"],
      [3, "Catalog C"],
    ]);
    for (const r of rows) {
      expect(r.position).not.toBeNull();
      expect(r.name).toBeTruthy();
    }
  });

  it("leaves out a favourite whose dish cannot be found, so no row is nameless (allowed null rate 0)", async () => {
    const rows = await loadMyFavourites(
      {
        slots: async () => [A, B],
        cards: async (_u: string, favs: readonly Fav[]) => favs.map((f, i) => (i === 0 ? null : card(f, "B"))),
      },
      USER,
    );
    expect(rows.map((r) => r.name)).toEqual(["B"]);
  });

  it("a failed read throws (the page shows the load error)", async () => {
    await expect(
      loadMyFavourites(
        {
          slots: async () => {
            throw new Error("db down");
          },
          cards: async () => [],
        },
        USER,
      ),
    ).rejects.toThrow();
  });
});

// Round 2 (review-correctness Medium; AC-05-42): a remove deletes the row only while it still holds the dish being
// removed. Race: this request read X at position 2; meanwhile another device removed X and added Y, which took the
// lowest free position, 2. The delete must not remove Y; 0 rows deleted means X is already gone (ok).
describe("saveMyFavourite: remove matches the dish, not only the position (round 2, AC-05-42)", () => {
  it("the delete names the favourite being removed, so the store can match dish_id or custom_dish_id", async () => {
    const s = fakeStore([A, B, C]);
    await save(s.store, fakeEvents().events, { action: "remove", favourite: { dishId: "T-B/ref" } });
    expect(s.deletes).toEqual([{ position: 2, favourite: { dishId: "T-B/ref" } }]);
  });

  it("a looked-up favourite is deleted by its custom dish id", async () => {
    const s = fakeStore([A, L]);
    await save(s.store, fakeEvents().events, { action: "remove", favourite: { customDishId: CUSTOM } });
    expect(s.deletes).toEqual([{ position: 2, favourite: { customDishId: CUSTOM } }]);
  });

  it("race: position 2 now holds another dish; removing the old one never deletes it and answers ok (already gone)", async () => {
    const Y: Slot = { position: 2, favourite: { dishId: "T-Y/ref" } };
    const s = fakeStore([A, Y, C], { staleRead: [A, B, C] });
    const r = await save(s.store, fakeEvents().events, { action: "remove", favourite: { dishId: "T-B/ref" } });
    expect(r).toMatchObject({ ok: true });
    expect(s.current(), "Y, which the user never asked to remove, stays").toEqual([A, Y, C]);
  });
});
