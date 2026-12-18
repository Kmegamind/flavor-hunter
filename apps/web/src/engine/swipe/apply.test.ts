// applyBatch (#46): the engine part of AC-03-17. Nope → Not for me list, Want to try → list,
// Curious → openness only, all applied in one update with a new profile snapshot and the changed dimensions.
import { describe, expect, it } from "vitest";

import { DEFAULT_ENGINE_CONFIG } from "../profile/config";
import { buildProfile } from "../profile/profile";
import { baseInput, flavour } from "../profile/test-fixtures";
import type { FlavourVector } from "../types";
import { CHANGE_THRESHOLD, activeActions, applyBatch, type SwipeAction, type SwipeActionKind } from "./apply";

const BATCH = "B-1";

function act(position: number, action: SwipeActionKind, extra: Partial<SwipeAction> = {}): SwipeAction {
  return {
    batchId: BATCH,
    position,
    dishId: `D-${position}`,
    action,
    createdAt: new Date(Date.UTC(2026, 11, 18, 12, 0, position)).toISOString(),
    undoneAt: null,
    ...extra,
  };
}

function flavoursFor(n: number, vector: FlavourVector): Map<string, FlavourVector> {
  return new Map(Array.from({ length: n }, (_, i) => [`D-${i}`, vector]));
}

describe("applyBatch", () => {
  it("maps Nope → Not for me, Want to try → Want to try list, Curious → openness only", () => {
    const actions = [act(0, "nope"), act(1, "want"), act(2, "curious"), act(3, "want"), act(4, "curious")];
    const result = applyBatch({ profile: baseInput({ flavours: flavoursFor(5, flavour()) }), curiousCount: 1 }, actions);
    expect(result.ledger).toEqual([
      { list: "not_for_me", dishId: "D-0" },
      { list: "want_to_try", dishId: "D-1" },
      { list: "want_to_try", dishId: "D-3" },
    ]);
    expect(result.signals.map((s) => [s.dishId, s.kind, s.source])).toEqual([
      ["D-0", "negative", "swipe"],
      ["D-1", "positive", "swipe"],
      ["D-3", "positive", "swipe"],
    ]);
    expect(result.curiousAdded).toBe(2);
    expect(result.curiousCount).toBe(3);
    expect(result.signals.some((s) => s.dishId === "D-2" || s.dishId === "D-4")).toBe(false);
  });

  it("gives signals stable ids and the action's timestamp, so replay order and undo work", () => {
    const actions = [act(0, "nope"), act(1, "want")];
    const result = applyBatch({ profile: baseInput({ flavours: flavoursFor(2, flavour()) }), curiousCount: 0 }, actions);
    expect(result.signals.map((s) => s.id)).toEqual(["swipe:B-1:0", "swipe:B-1:1"]);
    expect(result.signals[0]?.createdAt).toBe(actions[0]?.createdAt);
    expect(result.signals.every((s) => s.undoneAt === null)).toBe(true);
  });

  it("treats 'I'm eating this now' as a strong positive with no ledger list (the Eat this flow stamps it)", () => {
    const result = applyBatch({ profile: baseInput({ flavours: flavoursFor(1, flavour()) }), curiousCount: 0 }, [act(0, "eat")]);
    expect(result.ledger).toEqual([]);
    expect(result.signals.map((s) => [s.kind, s.source])).toEqual([["positive", "card"]]);
  });

  it("ignores undone actions and keeps the latest standing action per position", () => {
    const actions = [
      act(0, "nope", { undoneAt: "2026-12-18T12:00:05.000Z" }),
      act(0, "want", { createdAt: "2026-12-18T12:00:06.000Z" }),
      act(1, "curious", { undoneAt: "2026-12-18T12:00:07.000Z" }),
    ];
    expect(activeActions(actions).map((a) => [a.position, a.action])).toEqual([[0, "want"]]);
    const result = applyBatch({ profile: baseInput({ flavours: flavoursFor(2, flavour()) }), curiousCount: 0 }, actions);
    expect(result.ledger).toEqual([{ list: "want_to_try", dishId: "D-0" }]);
    expect(result.curiousAdded).toBe(0);
  });

  it("rejects actions from more than one batch", () => {
    expect(() => applyBatch({ profile: baseInput(), curiousCount: 0 }, [act(0, "nope"), act(1, "want", { batchId: "B-2" })])).toThrow(
      /one batch/,
    );
  });

  it("returns the profile rebuilt with the new signals (one update), equal to buildProfile on the full log", () => {
    const input = baseInput({ flavours: flavoursFor(10, flavour({ sour_citrus: 0.95 }, 0.4)) });
    const actions = Array.from({ length: 10 }, (_, i) => act(i, "want"));
    const result = applyBatch({ profile: input, curiousCount: 0 }, actions);
    expect(result.before).toEqual(buildProfile(input, DEFAULT_ENGINE_CONFIG));
    expect(result.profile).toEqual(buildProfile({ ...input, signals: [...input.signals, ...result.signals] }, DEFAULT_ENGINE_CONFIG));
    expect(result.profile.appliedSignalIds).toHaveLength(10);
  });

  it("lists dimensions that moved meaningfully, biggest first, and marks a steady batch", () => {
    const input = baseInput({ flavours: flavoursFor(10, flavour({ sour_citrus: 0.95 }, 0.4)) });
    const moved = applyBatch({ profile: input, curiousCount: 0 }, Array.from({ length: 10 }, (_, i) => act(i, "want")));
    expect(moved.steady).toBe(false);
    expect(moved.changedDims[0]?.dimension).toBe("sour_citrus");
    expect(moved.changedDims[0]?.direction).toBe("up");
    for (const c of moved.changedDims) {
      expect(c.shift).toBeGreaterThanOrEqual(CHANGE_THRESHOLD);
      expect(moved.profile.weightedDimensions).toContain(c.dimension);
      expect(c.to).toEqual(moved.profile.dimensions[c.dimension]);
      expect(c.from).toEqual(moved.before.dimensions[c.dimension]);
    }
    const shifts = moved.changedDims.map((c) => c.shift);
    expect(shifts).toEqual([...shifts].sort((a, b) => b - a));

    const curiousOnly = applyBatch({ profile: input, curiousCount: 0 }, Array.from({ length: 10 }, (_, i) => act(i, "curious")));
    expect(curiousOnly.changedDims).toEqual([]);
    expect(curiousOnly.steady).toBe(true);
    expect(curiousOnly.profile).toEqual(curiousOnly.before);
  });

  it("does not mutate its inputs", () => {
    const input = baseInput({ flavours: flavoursFor(2, flavour()) });
    const actions = [act(0, "nope"), act(1, "want")];
    const frozen = JSON.stringify({ signals: input.signals, actions });
    applyBatch({ profile: input, curiousCount: 0 }, actions);
    expect(JSON.stringify({ signals: input.signals, actions })).toBe(frozen);
  });
});
