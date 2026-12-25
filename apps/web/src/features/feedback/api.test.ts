/**
 * The browser client for "How was it?" on the shared scale (issue #252; docs/features/04-feedback.md AC-04-16,
 * AC-04-07, data dependencies: `feedback.answer` is crave / would_order / wouldnt_order).
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { feedbackApi } from "./api";

const MEAL = "00000000-0000-4000-b000-000000000001";
type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("feedbackApi.answer (#252)", () => {
  it("POSTs the shared-scale answer and chips as { mealLogId, answer, reasons }", async () => {
    const fetchMock = vi.fn<FetchLike>(async () => Response.json({ result: { feedbackId: "fb-1" } }));
    vi.stubGlobal("fetch", fetchMock);

    const r = await feedbackApi.answer(MEAL, "wouldnt_order", ["too_spicy", "dont_show"]);

    expect(r).toEqual({ feedbackId: "fb-1" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/feedback/answer");
    expect(JSON.parse(String(init?.body))).toEqual({
      mealLogId: MEAL,
      answer: "wouldnt_order",
      reasons: ["too_spicy", "dont_show"],
    });
  });

  it("sends Crave as crave with no reasons", async () => {
    const fetchMock = vi.fn<FetchLike>(async () => Response.json({ result: { feedbackId: "fb-2" } }));
    vi.stubGlobal("fetch", fetchMock);
    await feedbackApi.answer(MEAL, "crave", []);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ mealLogId: MEAL, answer: "crave", reasons: [] });
  });
});
