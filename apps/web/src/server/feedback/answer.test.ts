import { describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import type { ProfileSignal } from "../../engine/profile/types";
import type { SignalInput } from "../signals/signals";
import {
  answerFeedback,
  answerFeedbackResponse,
  listsOf,
  signalsForAnswer,
  undoFeedback,
  undoFeedbackResponse,
  type FeedbackAnswerDeps,
  type FeedbackRating,
  type FeedbackReason,
} from "./answer";

const USER = "00000000-0000-4000-a000-000000000001";
const MEAL = "00000000-0000-4000-b000-000000000001";
const DISH = "EA-JP-044/ref";

describe("signalsForAnswer: answers and reason chips map to scoped signals (04 Engine)", () => {
  const kinds = (rating: FeedbackRating, reasons: FeedbackReason[] = []) =>
    signalsForAnswer(DISH, rating, reasons).map((s) => [s.kind, s.dimension ?? null, s.source, s.dishId]);

  it("Loved it is a positive feedback signal (the Loved list)", () => {
    expect(kinds("loved")).toEqual([["positive", null, "feedback", DISH]]);
  });

  it("It was fine is a neutral observation, not missing and not negative (AC-04-06)", () => {
    expect(kinds("fine")).toEqual([["neutral", null, "feedback", DISH]]);
  });

  it("Not for me is a whole-dish negative, plus one scoped signal per reason", () => {
    expect(kinds("not_for_me")).toEqual([["negative", null, "feedback", DISH]]);
    expect(kinds("not_for_me", ["too_spicy"])).toEqual([
      ["negative", null, "feedback", DISH],
      ["too_much", "chili_heat", "feedback", DISH],
    ]);
    expect(kinds("not_for_me", ["too_mild"])[1]).toEqual(["too_little", "chili_heat", "feedback", DISH]);
    expect(kinds("not_for_me", ["too_heavy"])[1]).toEqual(["too_much", "richness", "feedback", DISH]);
  });

  it("Too sour maps to too_much on both sour_citrus and sour_ferment", () => {
    expect(kinds("not_for_me", ["too_sour"])).toEqual([
      ["negative", null, "feedback", DISH],
      ["too_much", "sour_citrus", "feedback", DISH],
      ["too_much", "sour_ferment", "feedback", DISH],
    ]);
  });

  it("Not my thing is the whole-dish negative only", () => {
    expect(kinds("not_for_me", ["not_my_thing"])).toEqual([["negative", null, "feedback", DISH]]);
  });
});

/** In-memory signals, meal logs and feedback rows for one user. */
type MealState = "pending" | "shown" | "answered" | "dismissed" | "expired";

function fakeWorld(state: MealState = "pending") {
  const signals: ProfileSignal[] = [];
  const meal = { id: MEAL, dishId: DISH, state };
  const feedback: {
    id: string;
    mealLogId: string;
    rating: FeedbackRating;
    reasons: FeedbackReason[];
    signalIds: string[];
    undone: boolean;
  }[] = [];
  const events: { name: string; props: Record<string, unknown> }[] = [];
  let n = 0;
  const nextId = () => `00000000-0000-4000-c000-${String(++n).padStart(12, "0")}`;
  const record = (input: SignalInput): ProfileSignal => {
    const s: ProfileSignal = {
      id: nextId(),
      kind: input.kind,
      dishId: input.dishId,
      ...(input.dimension ? { dimension: input.dimension } : {}),
      source: input.source,
      createdAt: new Date(Date.UTC(2026, 11, 19, 12, 0, n)).toISOString(),
      undoneAt: null,
    };
    signals.push(s);
    return s;
  };
  const deps: FeedbackAnswerDeps = {
    userId: async () => USER,
    feedback: {
      async claim(_u, mealLogId) {
        if (mealLogId !== meal.id || meal.state === "answered") return null;
        meal.state = "answered";
        return { dishId: meal.dishId };
      },
      async release(_u, mealLogId) {
        if (mealLogId === meal.id && meal.state === "answered") meal.state = "pending";
      },
      async insert(_u, row) {
        const id = nextId();
        feedback.push({ id, ...row, reasons: [...row.reasons], signalIds: [...row.signalIds], undone: false });
        return { id };
      },
      async undo(_u, feedbackId) {
        const row = feedback.find((f) => f.id === feedbackId && !f.undone);
        if (!row) return null;
        row.undone = true;
        return { mealLogId: row.mealLogId, signalIds: row.signalIds };
      },
    },
    signals: {
      record: async (_u, inputs) => inputs.map(record),
      async undo(_u, id) {
        const i = signals.findIndex((s) => s.id === id && s.undoneAt === null);
        if (i < 0) return null;
        signals[i] = { ...signals[i], undoneAt: new Date().toISOString() };
        return signals[i];
      },
    },
    logEvent: async (_u, name, props) => {
      events.push({ name, props });
    },
  };
  return { deps, signals, meal, feedback, events, record };
}

const standing = (signals: ProfileSignal[]) => signals.filter((s) => s.undoneAt === null);

describe("answerFeedback", () => {
  it("Loved it: the dish goes to Loved and leaves Want to try; feedback_submitted is logged (AC-04-05)", async () => {
    const w = fakeWorld();
    w.record({ kind: "positive", dishId: DISH, source: "swipe" }); // on Want to try from a right swipe
    expect(listsOf(w.signals)).toEqual({ loved: [], wantToTry: [DISH], notForMe: [] });

    const r = await answerFeedback(w.deps, USER, { mealLogId: MEAL, rating: "loved", reasons: [] });
    expect(r.ok).toBe(true);
    expect(listsOf(w.signals)).toEqual({ loved: [DISH], wantToTry: [], notForMe: [] });
    expect(w.meal.state).toBe("answered");
    expect(w.feedback).toHaveLength(1);
    expect(w.feedback[0]).toMatchObject({ mealLogId: MEAL, rating: "loved", reasons: [] });
    expect(w.events).toEqual([
      { name: "feedback_submitted", props: { meal_log_id: MEAL, rating: "loved", reasons: [], n_reasons: 0 } },
    ]);
  });

  it("It was fine: a neutral signal, no list changes (AC-04-06)", async () => {
    const w = fakeWorld();
    w.record({ kind: "positive", dishId: DISH, source: "swipe" });
    await answerFeedback(w.deps, USER, { mealLogId: MEAL, rating: "fine", reasons: [] });
    expect(standing(w.signals).map((s) => s.kind)).toEqual(["positive", "neutral"]);
    expect(listsOf(w.signals)).toEqual({ loved: [], wantToTry: [DISH], notForMe: [] });
  });

  it("Not for me with reasons: the Not for me list with the reasons, scoped signals stored (AC-04-08)", async () => {
    const w = fakeWorld();
    const r = await answerFeedback(w.deps, USER, {
      mealLogId: MEAL,
      rating: "not_for_me",
      reasons: ["too_sour", "too_spicy"],
    });
    expect(r.ok).toBe(true);
    expect(listsOf(w.signals).notForMe).toEqual([DISH]);
    expect(w.feedback[0]).toMatchObject({ rating: "not_for_me", reasons: ["too_spicy", "too_sour"] });
    expect(w.feedback[0].signalIds).toEqual(w.signals.map((s) => s.id));
    expect(w.events[0]).toEqual({
      name: "feedback_submitted",
      props: { meal_log_id: MEAL, rating: "not_for_me", reasons: ["too_spicy", "too_sour"], n_reasons: 2 },
    });
  });

  it("Not for me with no reason is allowed (Done is enabled with zero chips, AC-04-07)", async () => {
    const w = fakeWorld();
    const r = await answerFeedback(w.deps, USER, { mealLogId: MEAL, rating: "not_for_me", reasons: [] });
    expect(r.ok).toBe(true);
    expect(w.signals.map((s) => s.kind)).toEqual(["negative"]);
  });

  it("refuses a meal log that is unknown (or someone else's) or already answered", async () => {
    const w = fakeWorld();
    const other = MEAL.replace(/1$/, "9");
    expect(await answerFeedback(w.deps, USER, { mealLogId: other, rating: "loved", reasons: [] })).toEqual({
      ok: false,
      error: "not_found",
    });
    expect(w.signals).toEqual([]);
    const v = fakeWorld();
    await answerFeedback(v.deps, USER, { mealLogId: MEAL, rating: "loved", reasons: [] });
    const again = await answerFeedback(v.deps, USER, { mealLogId: MEAL, rating: "fine", reasons: [] });
    expect(again.ok).toBe(false);
    expect(v.feedback).toHaveLength(1);
  });

  it("a failed answer leaves no signal standing and the meal log as it was", async () => {
    const w = fakeWorld();
    w.deps.feedback.insert = async () => {
      throw new Error("insert failed");
    };
    await expect(answerFeedback(w.deps, USER, { mealLogId: MEAL, rating: "loved", reasons: [] })).rejects.toThrow();
    expect(standing(w.signals)).toEqual([]);
    expect(w.meal.state).toBe("pending");
  });

  it("a meal from the earlier automatic prompt (shown, dismissed or expired) can still be answered", async () => {
    for (const state of ["shown", "dismissed", "expired"] as const) {
      const w = fakeWorld(state);
      expect((await answerFeedback(w.deps, USER, { mealLogId: MEAL, rating: "fine", reasons: [] })).ok).toBe(true);
    }
  });
});

describe("undoFeedback (AC-04-09)", () => {
  it("reverts the answer, its reasons and the list move; the meal can be answered again", async () => {
    const w = fakeWorld();
    w.record({ kind: "positive", dishId: DISH, source: "card" }); // Save for later → Want to try
    const before = listsOf(w.signals);
    const r = await answerFeedback(w.deps, USER, { mealLogId: MEAL, rating: "loved", reasons: [] });
    if (!r.ok) throw new Error("answer failed");
    expect(listsOf(w.signals)).toEqual({ loved: [DISH], wantToTry: [], notForMe: [] });

    const u = await undoFeedback(w.deps, USER, r.result.feedbackId);
    expect(u).toEqual({ ok: true, result: { feedbackId: r.result.feedbackId, mealLogId: MEAL } });
    expect(listsOf(w.signals)).toEqual(before);
    expect(w.feedback[0].undone).toBe(true);
    // Back to unanswered: its Recently eaten row shows "How was it?" again.
    expect(w.meal.state).toBe("pending");
    expect(w.events.map((e) => e.name)).toEqual(["feedback_submitted", "feedback_undone"]);
    expect(w.events[1].props).toEqual({ meal_log_id: MEAL });
  });

  it("undoing Not for me with reasons undoes every scoped signal and takes the dish off Not for me", async () => {
    const w = fakeWorld();
    const r = await answerFeedback(w.deps, USER, {
      mealLogId: MEAL,
      rating: "not_for_me",
      reasons: ["too_heavy", "too_sour", "not_my_thing"],
    });
    if (!r.ok) throw new Error("answer failed");
    expect(standing(w.signals)).toHaveLength(4);
    await undoFeedback(w.deps, USER, r.result.feedbackId);
    expect(standing(w.signals)).toEqual([]);
    expect(listsOf(w.signals).notForMe).toEqual([]);
  });

  it("a second undo finds nothing (a double tap is harmless)", async () => {
    const w = fakeWorld();
    const r = await answerFeedback(w.deps, USER, { mealLogId: MEAL, rating: "fine", reasons: [] });
    if (!r.ok) throw new Error("answer failed");
    await undoFeedback(w.deps, USER, r.result.feedbackId);
    expect(await undoFeedback(w.deps, USER, r.result.feedbackId)).toEqual({ ok: false, error: "not_found" });
    expect(w.events.filter((e) => e.name === "feedback_undone")).toHaveLength(1);
  });
});

describe("listsOf", () => {
  it("Not for me wins over the other lists, and undone signals count for nothing", () => {
    const s = (kind: ProfileSignal["kind"], source: ProfileSignal["source"], dishId: string, undone = false) =>
      ({ id: `${kind}-${dishId}-${source}`, kind, dishId, source, createdAt: "", undoneAt: undone ? "x" : null }) as ProfileSignal;
    expect(
      listsOf([
        s("positive", "feedback", "A"),
        s("negative", "card", "A"),
        s("positive", "swipe", "B"),
        s("positive", "feedback", "C", true),
        s("neutral", "feedback", "D"),
      ]),
    ).toEqual({ loved: [], wantToTry: ["B"], notForMe: ["A"] });
  });
});

describe("route handlers", () => {
  const post = (body: unknown) =>
    new Request("http://localhost/api/feedback/answer", { method: "POST", body: JSON.stringify(body) });

  it("POST /api/feedback/answer: 401, 400 on a bad rating or reasons, 404, 200", async () => {
    const w = fakeWorld();
    expect((await answerFeedbackResponse(post({}), { ...w.deps, userId: async () => null })).status).toBe(401);
    for (const bad of [
      { mealLogId: MEAL, rating: "great", reasons: [] },
      { mealLogId: MEAL, rating: "loved", reasons: ["too_spicy"] }, // reasons only with Not for me
      { mealLogId: MEAL, rating: "not_for_me", reasons: ["too_salty"] },
      { mealLogId: "x", rating: "fine", reasons: [] },
      { mealLogId: MEAL, rating: "fine", reasons: "too_spicy" },
    ]) {
      expect((await answerFeedbackResponse(post(bad), w.deps)).status, JSON.stringify(bad)).toBe(400);
    }
    expect(
      (await answerFeedbackResponse(post({ mealLogId: MEAL.replace("1", "2"), rating: "fine", reasons: [] }), w.deps))
        .status,
    ).toBe(404);
    const ok = await answerFeedbackResponse(post({ mealLogId: MEAL, rating: "not_for_me", reasons: ["too_mild"] }), w.deps);
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { result: { feedbackId: string; rating: string } };
    expect(body.result.rating).toBe("not_for_me");

    expect((await undoFeedbackResponse(post({ feedbackId: "nope" }), w.deps)).status).toBe(400);
    expect((await undoFeedbackResponse(post({ feedbackId: body.result.feedbackId }), w.deps)).status).toBe(200);
    expect((await undoFeedbackResponse(post({ feedbackId: body.result.feedbackId }), w.deps)).status).toBe(404);
  });

  it("answers carry no score, rating number or percentage (AC-04-14)", async () => {
    const w = fakeWorld();
    const res = await answerFeedbackResponse(post({ mealLogId: MEAL, rating: "loved", reasons: [] }), w.deps);
    expect(await res.text()).not.toMatch(/score|%|\b\d+(\.\d+)?\s*(stars?|points?)\b/i);
  });
});
