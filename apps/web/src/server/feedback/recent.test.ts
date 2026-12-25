import { describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import {
  RECENT_LIMIT,
  RECENT_WINDOW_MS,
  feedbackOpened,
  feedbackOpenedResponse,
  loadRecentlyEaten,
  selectRecent,
  type RecentlyEatenDeps,
  type StoredMeal,
} from "./recent";

const USER = "00000000-0000-4000-a000-000000000001";
const NOW = new Date("2026-12-19T18:00:00.000Z");
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();
const id = (n: number) => `00000000-0000-4000-b000-${String(n).padStart(12, "0")}`;
const meal = (n: number, h: number, over: Partial<StoredMeal> = {}): StoredMeal => ({
  id: id(n),
  dishId: `D${n}`,
  eatenAt: hoursAgo(h),
  undone: false,
  ...over,
});

function fakeDeps(meals: StoredMeal[], names: Record<string, string>, answers: Record<string, string> = {}) {
  const events: { name: string; props: Record<string, unknown> }[] = [];
  const deps: RecentlyEatenDeps = {
    userId: async () => USER,
    now: () => NOW,
    store: {
      meals: async () => meals,
      answers: async (_u, ids) =>
        new Map(
          ids
            .filter((m) => m in answers)
            .map((m) => [m, { answer: answers[m] as "crave" | "would_order" | "wouldnt_order", feedbackId: `fb-${m}` }]),
        ),
      dishNames: async (ids) => new Map(ids.filter((d) => d in names).map((d) => [d, names[d]])),
    },
    logEvent: async (_u, name, props) => {
      events.push({ name, props });
    },
  };
  return { deps, events };
}

describe("selectRecent", () => {
  it("keeps the last 7 days only, newest first (AC-04-01, AC-04-04)", () => {
    expect(RECENT_WINDOW_MS).toBe(7 * 24 * 3_600_000);
    const picked = selectRecent([meal(1, 7 * 24 + 1), meal(2, 30), meal(3, 2), meal(4, 7 * 24 - 1)], NOW);
    expect(picked.map((m) => m.id)).toEqual([id(3), id(2), id(4)]);
  });

  it("leaves out undone meals", () => {
    expect(selectRecent([meal(1, 2, { undone: true }), meal(2, 3)], NOW).map((m) => m.id)).toEqual([id(2)]);
  });

  it("lists at most 10", () => {
    expect(RECENT_LIMIT).toBe(10);
    const many = Array.from({ length: 14 }, (_, i) => meal(i + 1, i + 1));
    const picked = selectRecent(many, NOW);
    expect(picked).toHaveLength(10);
    expect(picked[0].id).toBe(id(1));
    expect(picked[9].id).toBe(id(10));
  });
});

describe("loadRecentlyEaten", () => {
  it("names each meal from the catalog and shows the answer already given, on the shared scale (AC-04-01, AC-04-03)", async () => {
    const { deps } = fakeDeps([meal(1, 5), meal(2, 30)], { D1: "Test noodles", D2: "Test stew" }, { [id(2)]: "would_order" });
    expect(await loadRecentlyEaten(deps, USER)).toEqual([
      { mealLogId: id(1), dishId: "D1", dishName: "Test noodles", eatenAt: hoursAgo(5), answer: null },
      {
        mealLogId: id(2),
        dishId: "D2",
        dishName: "Test stew",
        eatenAt: hoursAgo(30),
        answer: { answer: "would_order", feedbackId: `fb-${id(2)}` },
      },
    ]);
  });

  it("leaves out a meal whose dish is no longer in the catalog (it cannot be named)", async () => {
    const { deps } = fakeDeps([meal(1, 5), meal(2, 6)], { D2: "Test stew" });
    expect((await loadRecentlyEaten(deps, USER)).map((m) => m.dishId)).toEqual(["D2"]);
  });

  it("returns nothing and reads no names when nothing was eaten this week", async () => {
    const { deps } = fakeDeps([meal(1, 8 * 24)], { D1: "Test noodles" });
    const names = vi.spyOn(deps.store, "dishNames");
    expect(await loadRecentlyEaten(deps, USER)).toEqual([]);
    expect(names).not.toHaveBeenCalled();
  });
});

describe("feedbackOpened", () => {
  it("logs feedback_opened with the source recently_eaten", async () => {
    const { deps, events } = fakeDeps([], {});
    await feedbackOpened(deps, USER, id(1));
    expect(events).toEqual([{ name: "feedback_opened", props: { meal_log_id: id(1), source: "recently_eaten" } }]);
  });

  it("POST /api/feedback/opened: 401 signed out, 400 bad body, 200; a lost event is still 200", async () => {
    const post = (body: unknown) => new Request("http://localhost/x", { method: "POST", body: JSON.stringify(body) });
    const { deps } = fakeDeps([], {});
    expect((await feedbackOpenedResponse(post({ mealLogId: id(1) }), { ...deps, userId: async () => null })).status).toBe(
      401,
    );
    expect((await feedbackOpenedResponse(post({ mealLogId: "x" }), deps)).status).toBe(400);
    expect((await feedbackOpenedResponse(post({ mealLogId: id(1) }), deps)).status).toBe(200);
    deps.logEvent = async () => {
      throw new Error("down");
    };
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await feedbackOpenedResponse(post({ mealLogId: id(1) }), deps)).status).toBe(200);
    error.mockRestore();
  });
});
