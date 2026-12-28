/**
 * Issue #72: the HTTP side of Swipe (GET /api/swipe, POST /api/swipe/actions, POST /api/swipe/undo): request
 * checking and how service errors map to status codes. The service itself is tested in ./swipe.test.ts.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const service = vi.hoisted(() => ({
  getSwipeState: vi.fn(),
  recordSwipe: vi.fn(),
  recordDetailOpened: vi.fn(),
  recordPicksRefreshedChoice: vi.fn(),
  undoLastSwipe: vi.fn(),
}));
vi.mock("./swipe", async (importOriginal) => ({ ...(await importOriginal<typeof import("./swipe")>()), ...service }));

import {
  swipeActionResponse,
  swipeDetailResponse,
  swipeRefreshedChoiceResponse,
  swipeStateResponse,
  swipeUndoResponse,
} from "./handlers";
import { SwipeError, type SwipeDeps } from "./swipe";

const deps = {} as SwipeDeps;
const BATCH = "00000000-0000-4000-8000-000000000001";
const post = (body: unknown) =>
  new Request("http://localhost/api/swipe/actions", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });

describe("swipe handlers", () => {
  it("GET returns the state, never cached", async () => {
    service.getSwipeState.mockResolvedValueOnce({ kind: "out_of_cards" });
    const res = await swipeStateResponse(deps);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ kind: "out_of_cards" });
  });

  it("maps service errors: signed out 401, stale 409, nothing to undo 409", async () => {
    service.getSwipeState.mockRejectedValueOnce(new SwipeError("signed_out", "x"));
    expect((await swipeStateResponse(deps)).status).toBe(401);
    service.recordSwipe.mockRejectedValueOnce(new SwipeError("stale", "x"));
    expect((await swipeActionResponse(post({ batchId: BATCH, position: 1, action: "nope", input: "button" }), deps)).status).toBe(409);
    service.undoLastSwipe.mockRejectedValueOnce(new SwipeError("nothing_to_undo", "x"));
    expect((await swipeUndoResponse(post({ batchId: BATCH, position: 1 }), deps)).status).toBe(409);
  });

  it("passes a valid swipe to the service", async () => {
    service.recordSwipe.mockResolvedValueOnce({ kind: "out_of_cards" });
    const res = await swipeActionResponse(post({ batchId: BATCH, position: 3, action: "eat", input: "sheet" }), deps);
    expect(res.status).toBe(200);
    expect(service.recordSwipe).toHaveBeenLastCalledWith(deps, { batchId: BATCH, position: 3, action: "eat", input: "sheet" });
  });

  it.each([
    ["not JSON", "{"],
    ["no batch id", { position: 1, action: "nope", input: "button" }],
    ["a batch id that is not a uuid", { batchId: "b1", position: 1, action: "nope", input: "button" }],
    ["position 0", { batchId: BATCH, position: 0, action: "nope", input: "button" }],
    // An onboarding batch holds up to ONBOARDING_CARDS + ONBOARDING_REPLACEMENTS_MAX = 13 cards (AC-01-24, #250).
    ["position 14", { batchId: BATCH, position: 14, action: "nope", input: "button" }],
    ["a fractional position", { batchId: BATCH, position: 1.5, action: "nope", input: "button" }],
    ["an unknown action", { batchId: BATCH, position: 1, action: "like", input: "button" }],
    ["an unknown input", { batchId: BATCH, position: 1, action: "nope", input: "voice" }],
  ])("refuses a swipe with %s (400)", async (_label, body) => {
    service.recordSwipe.mockClear();
    const res = await swipeActionResponse(post(body), deps);
    expect(res.status).toBe(400);
    expect(service.recordSwipe).not.toHaveBeenCalled();
  });

  it("POST /api/swipe/refreshed logs the Picks Refreshed choice (204), refuses an unknown one, maps errors", async () => {
    service.recordPicksRefreshedChoice.mockResolvedValueOnce(undefined);
    const res = await swipeRefreshedChoiceResponse(post({ choice: "keep_swiping" }), deps);
    expect(res.status).toBe(204);
    expect(service.recordPicksRefreshedChoice).toHaveBeenLastCalledWith(deps, { choice: "keep_swiping" });
    service.recordPicksRefreshedChoice.mockClear();
    for (const body of ["{", {}, { choice: "later" }]) {
      expect((await swipeRefreshedChoiceResponse(post(body), deps)).status).toBe(400);
    }
    expect(service.recordPicksRefreshedChoice).not.toHaveBeenCalled();
    service.recordPicksRefreshedChoice.mockRejectedValueOnce(new SwipeError("signed_out", "x"));
    expect((await swipeRefreshedChoiceResponse(post({ choice: "dismissed" }), deps)).status).toBe(401);
  });

  it("refuses an undo without a batch id (400)", async () => {
    expect((await swipeUndoResponse(post({}), deps)).status).toBe(400);
  });

  // Issue #329 (AC-03-38): the undo names the card whose swipe it undoes, so a retry that lands twice undoes it once.
  it("undo needs the card position (400 without one) and passes it to the service (issue #329)", async () => {
    service.undoLastSwipe.mockReset();
    service.undoLastSwipe.mockResolvedValue({ kind: "out_of_cards" });
    for (const body of [{ batchId: BATCH }, { batchId: BATCH, position: 0 }, { batchId: BATCH, position: "2" }, { batchId: BATCH, position: 1.5 }]) {
      expect((await swipeUndoResponse(post(body), deps)).status).toBe(400);
    }
    expect(service.undoLastSwipe).not.toHaveBeenCalled();
    expect((await swipeUndoResponse(post({ batchId: BATCH, position: 2 }), deps)).status).toBe(200);
    expect(service.undoLastSwipe).toHaveBeenLastCalledWith(deps, { batchId: BATCH, position: 2 });
    service.undoLastSwipe.mockReset();
  });

  // Issue #356 (AC-03-39): an Undo for a card that never had a swipe is refused as stale by the service; the handler
  // answers 409 so the client reloads the batch (the existing stale path).
  it("an undo the service refuses as stale (a card never swiped, AC-03-39) answers 409", async () => {
    service.undoLastSwipe.mockRejectedValueOnce(new SwipeError("stale", "card 3 has no swipe"));
    expect((await swipeUndoResponse(post({ batchId: BATCH, position: 3 }), deps)).status).toBe(409);
  });

  it("POST /api/swipe/detail logs the opened card through the service (204), and maps errors", async () => {
    service.recordDetailOpened.mockResolvedValueOnce(undefined);
    const res = await swipeDetailResponse(post({ batchId: BATCH, position: 2 }), deps);
    expect(res.status).toBe(204);
    expect(service.recordDetailOpened).toHaveBeenLastCalledWith(deps, { batchId: BATCH, position: 2 });
    service.recordDetailOpened.mockRejectedValueOnce(new SwipeError("stale", "x"));
    expect((await swipeDetailResponse(post({ batchId: BATCH, position: 2 }), deps)).status).toBe(409);
  });

  it.each([
    ["not JSON", "{"],
    ["a batch id that is not a uuid", { batchId: "b1", position: 1 }],
    ["position 0", { batchId: BATCH, position: 0 }],
    ["a dish id instead of a position", { batchId: BATCH, dishId: "D-1" }],
  ])("refuses a detail-opened report with %s (400)", async (_label, body) => {
    service.recordDetailOpened.mockClear();
    expect((await swipeDetailResponse(post(body), deps)).status).toBe(400);
    expect(service.recordDetailOpened).not.toHaveBeenCalled();
  });
});
