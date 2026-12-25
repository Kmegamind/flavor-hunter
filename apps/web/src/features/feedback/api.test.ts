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

/**
 * Issue #252 round 3 (review R2-1): two Undos of answers on the same dish that run at once can leave the dish on Liked
 * after both are undone. Coordinator default: feedback Undo calls from this browser run one after another.
 */
describe("feedbackApi.undo runs one call at a time (#252 R2-1)", () => {
  function pendingFetch() {
    const started: { body: unknown; finish: (ok?: boolean) => void }[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    const fetchMock = vi.fn<FetchLike>(
      (_url, init) =>
        new Promise<Response>((resolve) => {
          inFlight++;
          maxInFlight = Math.max(maxInFlight, inFlight);
          started.push({
            body: JSON.parse(String(init?.body)),
            finish: (ok = true) => {
              inFlight--;
              resolve(ok ? Response.json({ result: {} }) : Response.json({ error: "x" }, { status: 503 }));
            },
          });
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    return { started, fetchMock, maxInFlight: () => maxInFlight };
  }
  const tick = () => new Promise((r) => setTimeout(r, 0));

  it("a second Undo reaches the server only after the first has finished", async () => {
    const f = pendingFetch();
    const first = feedbackApi.undo("fb-1");
    const second = feedbackApi.undo("fb-2");
    await tick();
    expect(f.started.map((s) => s.body)).toEqual([{ feedbackId: "fb-1" }]);

    f.started[0].finish();
    await first;
    await tick();
    expect(f.started.map((s) => s.body)).toEqual([{ feedbackId: "fb-1" }, { feedbackId: "fb-2" }]);
    f.started[1].finish();
    await second;
    expect(f.maxInFlight()).toBe(1);
  });

  it("a failed Undo does not block the next one, and the failure still reaches its caller", async () => {
    const f = pendingFetch();
    const first = feedbackApi.undo("fb-1");
    const second = feedbackApi.undo("fb-2");
    await tick();
    expect(f.started).toHaveLength(1);
    f.started[0].finish(false);
    await expect(first).rejects.toThrow();
    await tick();
    expect(f.started).toHaveLength(2);
    f.started[1].finish();
    await expect(second).resolves.toBeUndefined();
    expect(f.maxInFlight()).toBe(1);
  });
});
