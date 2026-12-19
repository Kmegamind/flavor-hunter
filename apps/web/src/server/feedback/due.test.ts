import { describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import {
  DUE_AFTER_MS,
  EXPIRE_AFTER_MS,
  dismissFeedbackPrompt,
  dismissFeedbackResponse,
  nextFeedbackPrompt,
  nextFeedbackPromptResponse,
  planPrompts,
  type FeedbackDueDeps,
  type FeedbackState,
  type PendingMeal,
} from "./due";

const USER = "00000000-0000-4000-a000-000000000001";
const NOW = new Date("2026-12-19T18:00:00.000Z");
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000).toISOString();
const id = (n: number) => `00000000-0000-4000-b000-${String(n).padStart(12, "0")}`;

interface Row extends PendingMeal {
  state: FeedbackState;
}

function fakeDeps(rows: Row[], eligible: Record<string, string> = {}, clock = NOW) {
  const events: { name: string; props: Record<string, unknown> }[] = [];
  const deps: FeedbackDueDeps = {
    userId: async () => USER,
    now: () => clock,
    prompts: {
      async pending() {
        return rows
          .filter((r) => r.state === "pending")
          .sort((a, b) => a.eatenAt.localeCompare(b.eatenAt))
          .map(({ id, dishId, eatenAt }) => ({ id, dishId, eatenAt }));
      },
      async setState(_userId, ids, from, to) {
        const changed: string[] = [];
        for (const r of rows) {
          if (ids.includes(r.id) && r.state === from) {
            r.state = to;
            changed.push(r.id);
          }
        }
        return changed;
      },
    },
    eligibleDishNames: async (_userId, dishIds) =>
      new Map(dishIds.filter((d) => d in eligible).map((d) => [d, eligible[d]])),
    logEvent: async (_userId, name, props) => {
      events.push({ name, props });
    },
  };
  return { deps, events, rows };
}

describe("planPrompts (fake clock)", () => {
  it("is due at exactly 60 minutes, not at 59 (AC-04-01)", () => {
    expect(DUE_AFTER_MS).toBe(60 * 60 * 1000);
    const at59 = planPrompts([{ id: id(1), dishId: "D1", eatenAt: minutesAgo(59) }], NOW);
    expect(at59.due).toEqual([]);
    const at60 = planPrompts([{ id: id(1), dishId: "D1", eatenAt: minutesAgo(60) }], NOW);
    expect(at60.due.map((m) => m.id)).toEqual([id(1)]);
  });

  it("lists due meals oldest first (AC-04-02)", () => {
    const plan = planPrompts(
      [
        { id: id(2), dishId: "D2", eatenAt: minutesAgo(90) },
        { id: id(1), dishId: "D1", eatenAt: minutesAgo(300) },
        { id: id(3), dishId: "D3", eatenAt: minutesAgo(61) },
      ],
      NOW,
    );
    expect(plan.due.map((m) => m.id)).toEqual([id(1), id(2), id(3)]);
  });

  it("expires meals 7 days old or older, and they are not due (AC-04-04)", () => {
    expect(EXPIRE_AFTER_MS).toBe(7 * 24 * 60 * 60 * 1000);
    const week = 7 * 24 * 60;
    const plan = planPrompts(
      [
        { id: id(1), dishId: "D1", eatenAt: minutesAgo(week + 1) },
        { id: id(2), dishId: "D2", eatenAt: minutesAgo(week) },
        { id: id(3), dishId: "D3", eatenAt: minutesAgo(week - 1) },
      ],
      NOW,
    );
    expect(plan.expired.map((m) => m.id)).toEqual([id(1), id(2)]);
    expect(plan.due.map((m) => m.id)).toEqual([id(3)]);
  });
});

describe("nextFeedbackPrompt", () => {
  it("asks about the oldest due meal only, marks it shown and logs feedback_prompt_shown (AC-04-01, AC-04-02)", async () => {
    const { deps, events, rows } = fakeDeps(
      [
        { id: id(1), dishId: "D1", eatenAt: minutesAgo(180), state: "pending" },
        { id: id(2), dishId: "D2", eatenAt: minutesAgo(120), state: "pending" },
      ],
      { D1: "Dish One", D2: "Dish Two" },
    );
    const prompt = await nextFeedbackPrompt(deps, USER);
    expect(prompt).toEqual({ mealLogId: id(1), dishId: "D1", dishName: "Dish One" });
    expect(rows.map((r) => r.state)).toEqual(["shown", "pending"]);
    expect(events).toEqual([
      { name: "feedback_prompt_shown", props: { meal_log_id: id(1), dish_id: "D1", hours_since_eat: 3 } },
    ]);
  });

  it("the next open asks the next one; a meal already shown is never asked again (AC-04-02, AC-04-03)", async () => {
    const { deps } = fakeDeps(
      [
        { id: id(1), dishId: "D1", eatenAt: minutesAgo(180), state: "pending" },
        { id: id(2), dishId: "D2", eatenAt: minutesAgo(120), state: "pending" },
      ],
      { D1: "Dish One", D2: "Dish Two" },
    );
    expect((await nextFeedbackPrompt(deps, USER))?.mealLogId).toBe(id(1));
    expect((await nextFeedbackPrompt(deps, USER))?.mealLogId).toBe(id(2));
    expect(await nextFeedbackPrompt(deps, USER)).toBeNull();
  });

  it("nothing is due before 60 minutes", async () => {
    const { deps, events, rows } = fakeDeps([{ id: id(1), dishId: "D1", eatenAt: minutesAgo(59), state: "pending" }], {
      D1: "Dish One",
    });
    expect(await nextFeedbackPrompt(deps, USER)).toBeNull();
    expect(rows[0].state).toBe("pending");
    expect(events).toEqual([]);
  });

  it("drops prompts older than 7 days silently, recorded as expired with feedback_expired (AC-04-04)", async () => {
    const { deps, events, rows } = fakeDeps(
      [
        { id: id(1), dishId: "D1", eatenAt: minutesAgo(8 * 24 * 60), state: "pending" },
        { id: id(2), dishId: "D2", eatenAt: minutesAgo(120), state: "pending" },
      ],
      { D1: "Dish One", D2: "Dish Two" },
    );
    const prompt = await nextFeedbackPrompt(deps, USER);
    expect(prompt?.mealLogId).toBe(id(2));
    expect(rows.map((r) => r.state)).toEqual(["expired", "shown"]);
    expect(events.map((e) => e.name)).toEqual(["feedback_expired", "feedback_prompt_shown"]);
    expect(events[0].props).toEqual({ meal_log_id: id(1) });
  });

  it("skips a dish that is not eligible for the user now (it stays pending) and asks the next one", async () => {
    const { deps, rows } = fakeDeps(
      [
        { id: id(1), dishId: "BLOCKED", eatenAt: minutesAgo(180), state: "pending" },
        { id: id(2), dishId: "D2", eatenAt: minutesAgo(120), state: "pending" },
      ],
      { D2: "Dish Two" },
    );
    expect((await nextFeedbackPrompt(deps, USER))?.dishName).toBe("Dish Two");
    expect(rows.map((r) => r.state)).toEqual(["pending", "shown"]);
  });

  it("answers nothing when another open already took the meal (the state change found no pending row)", async () => {
    const { deps } = fakeDeps([{ id: id(1), dishId: "D1", eatenAt: minutesAgo(120), state: "pending" }], {
      D1: "Dish One",
    });
    deps.prompts.setState = async () => [];
    expect(await nextFeedbackPrompt(deps, USER)).toBeNull();
  });

  it("a lost event never fails the prompt", async () => {
    const { deps } = fakeDeps([{ id: id(1), dishId: "D1", eatenAt: minutesAgo(120), state: "pending" }], {
      D1: "Dish One",
    });
    deps.logEvent = async () => {
      throw new Error("events down");
    };
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await nextFeedbackPrompt(deps, USER))?.mealLogId).toBe(id(1));
    error.mockRestore();
  });
});

describe("dismissFeedbackPrompt", () => {
  it("records the dismissal once and logs feedback_dismissed (AC-04-03)", async () => {
    const { deps, events, rows } = fakeDeps([{ id: id(1), dishId: "D1", eatenAt: minutesAgo(120), state: "shown" }]);
    expect(await dismissFeedbackPrompt(deps, USER, id(1))).toBe(true);
    expect(rows[0].state).toBe("dismissed");
    expect(events).toEqual([{ name: "feedback_dismissed", props: { meal_log_id: id(1) } }]);
    expect(await dismissFeedbackPrompt(deps, USER, id(1))).toBe(false);
    expect(events).toHaveLength(1);
  });
});

describe("route handlers", () => {
  const post = (body: unknown) =>
    new Request("http://localhost/api/feedback", { method: "POST", body: JSON.stringify(body) });

  it("POST /api/feedback/due: 401 signed out, the prompt or null when signed in", async () => {
    const { deps } = fakeDeps([{ id: id(1), dishId: "D1", eatenAt: minutesAgo(120), state: "pending" }], {
      D1: "Dish One",
    });
    const signedOut = { ...deps, userId: async () => null };
    expect((await nextFeedbackPromptResponse(signedOut)).status).toBe(401);
    const first = await nextFeedbackPromptResponse(deps);
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ prompt: { mealLogId: id(1), dishId: "D1", dishName: "Dish One" } });
    expect(await (await nextFeedbackPromptResponse(deps)).json()).toEqual({ prompt: null });
  });

  it("POST /api/feedback/due: 503 without internals when the store fails", async () => {
    const { deps } = fakeDeps([]);
    deps.prompts.pending = async () => {
      throw new Error("secret detail");
    };
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await nextFeedbackPromptResponse(deps);
    expect(res.status).toBe(503);
    expect(await res.text()).not.toContain("secret");
    error.mockRestore();
  });

  it("POST /api/feedback/dismiss: 400 bad body, 404 nothing to dismiss, 200 dismissed", async () => {
    const { deps } = fakeDeps([{ id: id(1), dishId: "D1", eatenAt: minutesAgo(120), state: "shown" }]);
    expect((await dismissFeedbackResponse(post({ mealLogId: "nope" }), deps)).status).toBe(400);
    expect((await dismissFeedbackResponse(post({ mealLogId: id(9) }), deps)).status).toBe(404);
    expect((await dismissFeedbackResponse(post({ mealLogId: id(1) }), deps)).status).toBe(200);
  });
});
