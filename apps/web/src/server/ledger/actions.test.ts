/**
 * Issue 103 (AC-05-19 to AC-05-21; product rule 4): ledger row actions on the server. Remove takes a dish off Loved or
 * Want to try, the Not for me "Undo" moves a dish back, and the toast's Undo restores exactly the signals that action
 * undid, within a short window. Events: `ledger_item_removed`, `not_for_me_undone`.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import type { ProfileSignal, SignalKind, SignalSource } from "../../engine/profile/types";
import {
  RESTORE_WINDOW_MS,
  ledgerCraveResponse,
  ledgerRemoveResponse,
  ledgerRestoreResponse,
  removeFromLedger,
  restoreToLedger,
  type LedgerActionDeps,
} from "./actions";

const USER = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-12-19T12:00:00.000Z");

let n = 0;
function signal(kind: SignalKind, dishId: string, source: SignalSource, createdAt: string): ProfileSignal {
  n += 1;
  return { id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, kind, dishId, source, createdAt, undoneAt: null };
}

/** An in-memory signal store: undo sets undoneAt, restore clears it when the undo is recent enough. */
function fakeDeps(initial: ProfileSignal[], over: Partial<LedgerActionDeps> = {}) {
  const store = new Map(initial.map((s) => [s.id, { ...s }]));
  const events: { eventName: string; props: Record<string, unknown> }[] = [];
  const deps: LedgerActionDeps = {
    sessionUserId: async () => USER,
    signals: async () => [...store.values()].filter((s) => s.undoneAt === null),
    async undoSignals(_userId, ids) {
      return ids.filter((id) => {
        const s = store.get(id);
        if (!s || s.undoneAt !== null) return false;
        store.set(id, { ...s, undoneAt: NOW.toISOString() });
        return true;
      });
    },
    async restoreSignals(_userId, ids, since) {
      return ids.filter((id) => {
        const s = store.get(id);
        if (!s || s.undoneAt === null || new Date(s.undoneAt) < since) return false;
        store.set(id, { ...s, undoneAt: null });
        return true;
      });
    },
    logEvent: async (_userId, eventName, props) => void events.push({ eventName, props }),
    now: () => NOW,
    ...over,
  };
  return { deps, store, events };
}

const standing = (store: Map<string, ProfileSignal>) => [...store.values()].filter((s) => s.undoneAt === null).map((s) => s.id);

describe("removeFromLedger: Remove on Loved and Want to try (AC-05-19, AC-05-20)", () => {
  it("undoes every standing positive signal on the dish, so it leaves the list and does not move to another one", async () => {
    const swipe = signal("positive", "A/ref", "swipe", "2026-12-10T10:00:00.000Z");
    const card = signal("positive", "A/ref", "card", "2026-12-11T10:00:00.000Z");
    const other = signal("positive", "B/ref", "swipe", "2026-12-12T10:00:00.000Z");
    const { deps, store, events } = fakeDeps([swipe, card, other]);

    const result = await removeFromLedger(deps, USER, "want_to_try", "A/ref");

    expect(result).toEqual({ signalIds: [swipe.id, card.id] });
    expect(standing(store)).toEqual([other.id]);
    expect(events).toEqual([{ eventName: "ledger_item_removed", props: { list: "want_to_try", dish_id: "A/ref" } }]);
  });

  it("removes a Loved dish with its earlier Want to try save, so it does not reappear on Want to try", async () => {
    const saved = signal("positive", "L/ref", "swipe", "2026-12-01T10:00:00.000Z");
    const loved = signal("positive", "L/ref", "feedback", "2026-12-02T10:00:00.000Z");
    const scoped = signal("too_much", "L/ref", "feedback", "2026-12-02T10:00:00.000Z");
    const { deps, store, events } = fakeDeps([saved, loved, scoped]);

    expect(await removeFromLedger(deps, USER, "loved", "L/ref")).toEqual({ signalIds: [saved.id, loved.id] });
    expect(standing(store)).toEqual([scoped.id]);
    expect(events[0]).toEqual({ eventName: "ledger_item_removed", props: { list: "loved", dish_id: "L/ref" } });
  });

  it("changes nothing when the dish is not on that list (null), e.g. a Loved dish removed from Want to try", async () => {
    const saved = signal("positive", "L/ref", "swipe", "2026-12-01T10:00:00.000Z");
    const loved = signal("positive", "L/ref", "feedback", "2026-12-02T10:00:00.000Z");
    const { deps, store, events } = fakeDeps([saved, loved]);

    expect(await removeFromLedger(deps, USER, "want_to_try", "L/ref")).toBeNull();
    expect(await removeFromLedger(deps, USER, "loved", "NOPE/ref")).toBeNull();
    expect(standing(store)).toEqual([saved.id, loved.id]);
    expect(events).toEqual([]);
  });

  it("never fails the action when the event is lost", async () => {
    const s = signal("positive", "A/ref", "swipe", "2026-12-10T10:00:00.000Z");
    const { deps } = fakeDeps([s], {
      logEvent: async () => {
        throw new Error("down");
      },
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await removeFromLedger(deps, USER, "want_to_try", "A/ref")).toEqual({ signalIds: [s.id] });
    error.mockRestore();
  });
});

describe("removeFromLedger: Undo on Not for me (AC-05-21)", () => {
  it("undoes every standing negative signal on the dish and logs not_for_me_undone with the days since the newest", async () => {
    const card = signal("negative", "N/ref", "card", "2026-12-09T12:00:00.000Z");
    const swipe = signal("negative", "N/ref", "swipe", "2026-12-16T11:00:00.000Z");
    const saved = signal("positive", "N/ref", "swipe", "2026-12-01T10:00:00.000Z");
    const { deps, store, events } = fakeDeps([card, swipe, saved]);

    expect(await removeFromLedger(deps, USER, "not_for_me", "N/ref")).toEqual({ signalIds: [card.id, swipe.id] });
    // The positive signal stands: the dish moves back to Want to try, as before it was turned down.
    expect(standing(store)).toEqual([saved.id]);
    expect(events).toEqual([
      { eventName: "not_for_me_undone", props: { dish_id: "N/ref", source: "ledger", days_since_signal: 3 } },
    ]);
  });
});

describe("restoreToLedger: the toast's Undo (product rule 4)", () => {
  it("restores exactly the signals the action undid, so the row comes back", async () => {
    const a = signal("negative", "N/ref", "card", "2026-12-09T12:00:00.000Z");
    const { deps, store } = fakeDeps([a]);
    const removed = await removeFromLedger(deps, USER, "not_for_me", "N/ref");

    expect(await restoreToLedger(deps, USER, removed!.signalIds)).toEqual({ restored: [a.id] });
    expect(standing(store)).toEqual([a.id]);
  });

  it(`only restores an undo made in the last ${RESTORE_WINDOW_MS / 1000} s`, async () => {
    const a = signal("positive", "A/ref", "swipe", "2026-12-09T12:00:00.000Z");
    const { deps } = fakeDeps([a]);
    await removeFromLedger(deps, USER, "want_to_try", "A/ref");
    const later: LedgerActionDeps = { ...deps, now: () => new Date(NOW.getTime() + RESTORE_WINDOW_MS + 1) };

    expect(await restoreToLedger(later, USER, [a.id])).toEqual({ restored: [] });
  });
});

const post = (body: unknown) =>
  new Request("http://localhost/api/ledger", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });

describe("ledgerRemoveResponse and ledgerRestoreResponse", () => {
  it("answers 401 when signed out", async () => {
    const { deps } = fakeDeps([], { sessionUserId: async () => null });
    expect((await ledgerRemoveResponse(post({ list: "loved", dishId: "A/ref" }), deps)).status).toBe(401);
    expect((await ledgerRestoreResponse(post({ signalIds: [] }), deps)).status).toBe(401);
  });

  it.each([
    ["not JSON", "{"],
    ["an unknown list", { list: "curious", dishId: "A/ref" }],
    ["a bad dish id", { list: "loved", dishId: "../x" }],
    ["no dish id", { list: "loved" }],
  ])("answers 400 to Remove with %s", async (_name, body) => {
    const { deps } = fakeDeps([]);
    expect((await ledgerRemoveResponse(post(body), deps)).status).toBe(400);
  });

  it("answers 404 when the dish is not on the list, and 200 with the undone signal ids when it is", async () => {
    const s = signal("positive", "A/ref", "swipe", "2026-12-10T10:00:00.000Z");
    const { deps } = fakeDeps([s]);
    expect((await ledgerRemoveResponse(post({ list: "not_for_me", dishId: "A/ref" }), deps)).status).toBe(404);
    const ok = await ledgerRemoveResponse(post({ list: "want_to_try", dishId: "A/ref" }), deps);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ signalIds: [s.id] });
  });

  it.each([
    ["no list", {}],
    ["an empty list", { signalIds: [] }],
    ["a non-uuid", { signalIds: ["x"] }],
    ["too many ids", { signalIds: Array.from({ length: 51 }, () => "00000000-0000-4000-8000-000000000001") }],
  ])("answers 400 to restore with %s", async (_name, body) => {
    const { deps } = fakeDeps([]);
    expect((await ledgerRestoreResponse(post(body), deps)).status).toBe(400);
  });

  it("answers 404 when nothing could be restored, 200 when it was", async () => {
    const s = signal("negative", "N/ref", "card", "2026-12-10T10:00:00.000Z");
    const { deps } = fakeDeps([s]);
    expect((await ledgerRestoreResponse(post({ signalIds: [s.id] }), deps)).status).toBe(404);
    await removeFromLedger(deps, USER, "not_for_me", "N/ref");
    const ok = await ledgerRestoreResponse(post({ signalIds: [s.id] }), deps);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ restored: [s.id] });
  });

  it("answers 503 when the store fails", async () => {
    const { deps } = fakeDeps([], {
      signals: async () => {
        throw new Error("down");
      },
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await ledgerRemoveResponse(post({ list: "loved", dishId: "A/ref" }), deps)).status).toBe(503);
    error.mockRestore();
  });
});

/**
 * Round 3, safety review minor 2: the star toggle route (POST /api/ledger/crave, issue 253; AC-05-19, AC-05-30,
 * AC-12-08; PRD rule 4). Contract from src/server/ledger/actions.ts: 401 signed out (before the body is read or any
 * list is touched), 400 bad body, 404 when the dish is not on Liked or is an onboarding favourite (no star, AC-05-17),
 * 503 when the lists cannot be read or changed; 200 { crave }.
 */
describe("ledgerCraveResponse (round 3, safety minor 2)", () => {
  const liked = (entries: { dishId: string; crave: boolean; favourite?: boolean }[]) => async () => ({
    loved: entries.map((e) => ({ ...e, at: "2026-12-10T10:00:00.000Z", source: "swipe" as const, favourite: e.favourite ?? false })),
    want_to_try: [],
    not_for_me: [],
  });

  function craveDeps(over: Partial<LedgerActionDeps> = {}) {
    const lists = vi.fn(liked([{ dishId: "A/ref", crave: false }, { dishId: "F/ref", crave: false, favourite: true }]));
    const setCrave = vi.fn(async () => {});
    const { deps, events } = fakeDeps([], { lists, setCrave, ...over });
    return { deps, lists, setCrave, events };
  }

  it("answers 401 when signed out, and reads and writes nothing", async () => {
    const { deps, lists, setCrave } = craveDeps({ sessionUserId: async () => null });
    expect((await ledgerCraveResponse(post({ dishId: "A/ref", crave: true }), deps)).status).toBe(401);
    expect(lists).not.toHaveBeenCalled();
    expect(setCrave).not.toHaveBeenCalled();
  });

  it.each([
    ["not JSON", "{"],
    ["no dish id", { crave: true }],
    ["a bad dish id", { dishId: "../x", crave: true }],
    ["a non-boolean crave", { dishId: "A/ref", crave: "yes" }],
    ["no crave", { dishId: "A/ref" }],
  ])("answers 400 to %s, and writes nothing", async (_name, body) => {
    const { deps, setCrave } = craveDeps();
    expect((await ledgerCraveResponse(post(body), deps)).status).toBe(400);
    expect(setCrave).not.toHaveBeenCalled();
  });

  it("answers 503 when the lists cannot be read", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { deps, setCrave } = craveDeps({
      lists: async () => {
        throw new Error("down");
      },
    });
    expect((await ledgerCraveResponse(post({ dishId: "A/ref", crave: true }), deps)).status).toBe(503);
    expect(setCrave).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it("answers 503 when the store fails to write", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { deps } = craveDeps({
      setCrave: async () => {
        throw new Error("down");
      },
    });
    expect((await ledgerCraveResponse(post({ dishId: "A/ref", crave: true }), deps)).status).toBe(503);
    error.mockRestore();
  });

  it("answers 404 for a dish not on Liked and for an onboarding favourite (AC-05-17), writing nothing; 200 otherwise", async () => {
    const { deps, setCrave } = craveDeps();
    expect((await ledgerCraveResponse(post({ dishId: "Z/ref", crave: true }), deps)).status).toBe(404);
    expect((await ledgerCraveResponse(post({ dishId: "F/ref", crave: true }), deps)).status).toBe(404);
    expect(setCrave).not.toHaveBeenCalled();
    const ok = await ledgerCraveResponse(post({ dishId: "A/ref", crave: true }), deps);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ crave: true });
    expect(setCrave).toHaveBeenCalledWith(USER, "A/ref", true);
  });
});

/**
 * Round 3, correctness review blocking 2 (AC-05-17, AC-05-19, PRD rule 4): Remove on a Liked row whose dish is also an
 * onboarding favourite. Undoing the answer's list row leaves the favourite entry on Liked (favourites are never
 * withdrawn); that favourite entry must not be "withdrawn" with a second removed list row, because the toast's Undo
 * would then make two live rows for one dish (`user_dish_lists_one_live_idx`) and fail with 503.
 */
describe("removeFromLedger on an answered onboarding favourite (round 3, correctness blocking 2)", () => {
  it("undoes only the answer's own row: no markRemoved row for the favourite, so Undo restores exactly one row", async () => {
    const answerRow = signal("positive", "F/ref", "feedback", "2026-12-10T10:00:00.000Z");
    const answered = { dishId: "F/ref", at: "2026-12-10T10:00:00.000Z", source: "feedback" as const, crave: true, favourite: false };
    const favouriteEntry = { dishId: "F/ref", at: "2026-11-01T10:00:00.000Z", source: "my_taste" as const, crave: false, favourite: true };
    let removed = false;
    const markRemoved = vi.fn(async () => "00000000-0000-4000-8000-0000000000ff");
    const { deps, store } = fakeDeps([answerRow], {
      lists: async () => ({ loved: [removed ? favouriteEntry : answered], want_to_try: [], not_for_me: [] }),
      markRemoved,
    });
    const undo = deps.undoSignals;
    deps.undoSignals = async (u, ids) => {
      const done = await undo(u, ids);
      removed = true;
      return done;
    };

    const result = await removeFromLedger(deps, USER, "loved", "F/ref");

    expect(markRemoved).not.toHaveBeenCalled();
    expect(result).toEqual({ signalIds: [answerRow.id] });
    // The toast's Undo restores exactly that one row.
    const restored = await restoreToLedger(deps, USER, result!.signalIds);
    expect(restored.restored).toEqual([answerRow.id]);
    expect(standing(store)).toEqual([answerRow.id]);
  });
});
