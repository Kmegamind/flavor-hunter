/**
 * Issue #32: the pure half of the signals repository (input checks and row mapping). The database half (record,
 * undo, list through the Data API with row level security) is in tests/db/signals.test.ts, which needs the local
 * Supabase stack.
 */
import { describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { fromSignalRow, SignalInputError, toSignalRow, type SignalRow } from "./signals";

const USER = "00000000-0000-4000-a000-00000000000a";

describe("toSignalRow", () => {
  it("maps a whole-dish signal and leaves the dimension null", () => {
    expect(toSignalRow(USER, { kind: "negative", dishId: "EA-JP-044/ref", source: "card" })).toEqual({
      user_id: USER,
      kind: "negative",
      dish_id: "EA-JP-044/ref",
      dimension: null,
      source: "card",
    });
  });

  it("keeps the dimension of a scoped chip", () => {
    expect(
      toSignalRow(USER, { kind: "too_much", dishId: "EA-JP-044/ref", dimension: "chili_heat", source: "feedback" })
        .dimension,
    ).toBe("chili_heat");
  });

  it("drops a dimension passed with a whole-dish kind (the engine ignores it there)", () => {
    expect(
      toSignalRow(USER, { kind: "positive", dishId: "EA-JP-044/ref", dimension: "sweet", source: "swipe" }).dimension,
    ).toBeNull();
  });

  it.each([
    ["an unknown kind", { kind: "curious", dishId: "EA-JP-044/ref", source: "swipe" }],
    ["an unknown source", { kind: "positive", dishId: "EA-JP-044/ref", source: "chat" }],
    ["a scoped chip without a dimension", { kind: "too_little", dishId: "EA-JP-044/ref", source: "feedback" }],
    ["an unknown dimension", { kind: "too_much", dishId: "EA-JP-044/ref", dimension: "spicy", source: "feedback" }],
    ["an empty dish id", { kind: "positive", dishId: "", source: "card" }],
    ["a dish id with spaces", { kind: "positive", dishId: "EA JP 044", source: "card" }],
  ])("refuses %s", (_label, input) => {
    expect(() => toSignalRow(USER, input as never)).toThrow(SignalInputError);
  });
});

describe("fromSignalRow", () => {
  const row: SignalRow = {
    id: "00000000-0000-4000-b000-000000000001",
    kind: "too_much",
    dish_id: "EA-JP-044/ref",
    dimension: "chili_heat",
    source: "feedback",
    created_at: "2026-12-18T06:36:21.7466+00:00",
    undone_at: null,
  };

  it("returns the engine's ProfileSignal with ISO 8601 UTC timestamps", () => {
    expect(fromSignalRow(row)).toEqual({
      id: row.id,
      kind: "too_much",
      dishId: "EA-JP-044/ref",
      dimension: "chili_heat",
      source: "feedback",
      createdAt: "2026-12-18T06:36:21.746Z",
      undoneAt: null,
    });
  });

  it("omits the dimension of a whole-dish signal and converts undone_at", () => {
    const signal = fromSignalRow({ ...row, kind: "negative", dimension: null, undone_at: "2026-12-18T07:00:00+00:00" });
    expect(signal).not.toHaveProperty("dimension");
    expect(signal.undoneAt).toBe("2026-12-18T07:00:00.000Z");
  });
});
