import { describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import {
  FEEDBACK_ANSWERS,
  FEEDBACK_REASONS,
  answerFeedback,
  answerFeedbackResponse,
  parseFeedbackAnswer,
  undoFeedbackResponse,
  type FeedbackAnswerDeps,
} from "./answer";

/**
 * POST /api/feedback/answer on the shared scale (issue #252; docs/features/04-feedback.md AC-04-07, AC-04-16, data
 * dependencies). The writes themselves (feedback row with version_id, signals, Liked / Not for me list moves, Undo)
 * are tested against the real tables in tests/db/feedback.test.ts, so these tests do not fix the store interface.
 */

const USER = "00000000-0000-4000-a000-000000000001";
const MEAL = "00000000-0000-4000-b000-000000000001";

const SHARED_CHIPS = ["too_spicy", "too_sweet", "has_avoided", "other_version", "dont_show"];

/** Deps for requests that must be refused before anything is read or written: any store call fails the test. */
function refusingDeps(userId: string | null = USER): FeedbackAnswerDeps {
  const fail = () => {
    throw new Error("a refused request must not reach the store");
  };
  return new Proxy({ userId: async () => userId } as unknown as FeedbackAnswerDeps, {
    get(target, prop) {
      if (prop === "userId") return target.userId;
      if (prop === "then") return undefined;
      return new Proxy({}, { get: () => fail });
    },
  });
}

const post = (body: unknown) =>
  new Request("http://localhost/api/feedback/answer", { method: "POST", body: JSON.stringify(body) });

describe("the shared answer scale (AC-04-16, AC-04-07)", () => {
  it("answers are crave, would_order and wouldnt_order; never no_impression (the user has eaten the dish)", () => {
    expect([...FEEDBACK_ANSWERS]).toEqual(["crave", "would_order", "wouldnt_order"]);
  });

  it("the reason chips are the shared five, in screen order", () => {
    expect([...FEEDBACK_REASONS]).toEqual(SHARED_CHIPS);
  });
});

describe("parseFeedbackAnswer (#252)", () => {
  it("accepts each answer with no chips", () => {
    for (const answer of ["crave", "would_order", "wouldnt_order"]) {
      expect(parseFeedbackAnswer({ mealLogId: MEAL, answer, reasons: [] })).toEqual({ mealLogId: MEAL, answer, reasons: [] });
    }
  });

  it("accepts Wouldn't order with any of the shared chips, and with none (Done with zero chips)", () => {
    expect(parseFeedbackAnswer({ mealLogId: MEAL, answer: "wouldnt_order", reasons: SHARED_CHIPS })).toEqual({
      mealLogId: MEAL,
      answer: "wouldnt_order",
      reasons: SHARED_CHIPS,
    });
    expect(parseFeedbackAnswer({ mealLogId: MEAL, answer: "wouldnt_order" })).toEqual({
      mealLogId: MEAL,
      answer: "wouldnt_order",
      reasons: [],
    });
  });

  it("refuses the retired answers loved, fine and not_for_me (no new row is written on the old scale)", () => {
    for (const answer of ["loved", "fine", "not_for_me"]) {
      expect(parseFeedbackAnswer({ mealLogId: MEAL, answer, reasons: [] }), answer).toBeNull();
      expect(parseFeedbackAnswer({ mealLogId: MEAL, rating: answer, reasons: [] }), `rating ${answer}`).toBeNull();
    }
  });

  it("refuses no_impression and unknown answers", () => {
    for (const answer of ["no_impression", "great", "", 2, null]) {
      expect(parseFeedbackAnswer({ mealLogId: MEAL, answer, reasons: [] }), String(answer)).toBeNull();
    }
  });

  it("refuses the retired chips too_mild, too_heavy, too_sour and not_my_thing", () => {
    for (const chip of ["too_mild", "too_heavy", "too_sour", "not_my_thing"]) {
      expect(parseFeedbackAnswer({ mealLogId: MEAL, answer: "wouldnt_order", reasons: [chip] }), chip).toBeNull();
    }
  });

  it("refuses chips on Crave or Would order (chips go only with Wouldn't order)", () => {
    for (const answer of ["crave", "would_order"]) {
      expect(parseFeedbackAnswer({ mealLogId: MEAL, answer, reasons: ["too_spicy"] }), answer).toBeNull();
    }
  });

  // #282 Q1 (coordinator default 2026-12-26; AC-12-05, AC-04-08): the re-ask after "Not the version I know" records its
  // answer on the chosen version, so the request may carry that version id. The server checks it against the meal
  // (tests/db/picker.test.ts).
  it("keeps the chosen versionId of a re-ask, and refuses one that is not a dish id (#282 Q1)", () => {
    expect(parseFeedbackAnswer({ mealLogId: MEAL, answer: "crave", reasons: [], versionId: "crepe/savoury" })).toEqual({
      mealLogId: MEAL,
      answer: "crave",
      reasons: [],
      versionId: "crepe/savoury",
    });
    for (const bad of ["", " ", 7, ["crepe/savoury"], "x".repeat(200)]) {
      expect(parseFeedbackAnswer({ mealLogId: MEAL, answer: "crave", reasons: [], versionId: bad }), String(bad)).toBeNull();
    }
  });

  it("refuses a bad meal log id or a reasons value that is not a list", () => {
    expect(parseFeedbackAnswer({ mealLogId: "x", answer: "crave", reasons: [] })).toBeNull();
    expect(parseFeedbackAnswer({ mealLogId: MEAL, answer: "wouldnt_order", reasons: "too_spicy" })).toBeNull();
    expect(parseFeedbackAnswer(null)).toBeNull();
  });
});

describe("POST /api/feedback/answer and /undo: refusals (#252)", () => {
  it("401 when signed out", async () => {
    expect((await answerFeedbackResponse(post({ mealLogId: MEAL, answer: "crave", reasons: [] }), refusingDeps(null))).status).toBe(
      401,
    );
    expect((await undoFeedbackResponse(post({ feedbackId: MEAL }), refusingDeps(null))).status).toBe(401);
  });

  it("400 on a retired answer, a retired chip, a chip on Crave, or no_impression; nothing is read or written", async () => {
    for (const bad of [
      { mealLogId: MEAL, answer: "loved", reasons: [] },
      { mealLogId: MEAL, rating: "loved", reasons: [] },
      { mealLogId: MEAL, answer: "fine", reasons: [] },
      { mealLogId: MEAL, answer: "not_for_me", reasons: ["too_spicy"] },
      { mealLogId: MEAL, answer: "wouldnt_order", reasons: ["too_heavy"] },
      { mealLogId: MEAL, answer: "crave", reasons: ["dont_show"] },
      { mealLogId: MEAL, answer: "no_impression", reasons: [] },
    ]) {
      expect((await answerFeedbackResponse(post(bad), refusingDeps())).status, JSON.stringify(bad)).toBe(400);
    }
  });

  // Review-safety minor 2 (#282; AC-04-08, AC-04-17): the re-ask never carries "Not the version I know". Both refusals
  // (the body parser and answerFeedback itself) are checked here; refusingDeps fails the test on any store call.
  it("[#282] other_version together with a re-ask versionId is refused before anything is read or written (AC-04-08, AC-04-17)", async () => {
    const body = { mealLogId: MEAL, answer: "wouldnt_order", reasons: ["too_spicy", "other_version"], versionId: "crepe/savoury" };
    expect(parseFeedbackAnswer(body)).toBeNull();
    expect((await answerFeedbackResponse(post(body), refusingDeps())).status).toBe(400);
    const direct = await answerFeedback(refusingDeps(), USER, {
      mealLogId: MEAL,
      answer: "wouldnt_order",
      reasons: ["other_version"],
      versionId: "crepe/savoury",
    });
    expect(direct.ok).toBe(false);
  });
});
