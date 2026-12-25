/**
 * Issue #32: the pure half of the signals repository (input checks and row mapping). The database half (record,
 * undo, list through the Data API with row level security) is in tests/db/signals.test.ts, which needs the local
 * Supabase stack.
 */
import { describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import type { SupabaseClient } from "@supabase/supabase-js";

import { fromSignalRow, listSignals, SignalInputError, toSignalRow, type SignalRow } from "./signals";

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

/**
 * A tiny in-memory stand-in for the Data API query builder: it applies eq / is / in filters to the rows, so the test
 * checks what listSignals returns, not how it builds the query.
 */
function fakeClient(rows: SignalRow[]): SupabaseClient {
  const builder = (current: SignalRow[]) => {
    const chain: Record<string, unknown> = {
      select: () => chain,
      eq: (col: keyof SignalRow, value: unknown) => builder(current.filter((r) => r[col] === value)),
      is: (col: keyof SignalRow, value: unknown) => builder(current.filter((r) => r[col] === value)),
      in: (col: keyof SignalRow, values: readonly unknown[]) => builder(current.filter((r) => values.includes(r[col]))),
      order: () => chain,
      limit: (n: number) => builder(current.slice(0, n)),
      then: (resolve: (v: { data: SignalRow[]; error: null }) => unknown) =>
        resolve({ data: current.map((r) => ({ ...r })), error: null }),
    };
    return chain;
  };
  return {
    from: (table: string) => {
      if (table !== "user_signals") throw new Error(`unexpected table ${table}`);
      return builder(rows);
    },
  } as unknown as SupabaseClient;
}

describe("listSignals: the shared-scale kinds never reach the replay (issue 252, review finding 3)", () => {
  const row = (id: string, kind: string, undone: string | null = null) =>
    ({
      id,
      user_id: USER,
      kind,
      dish_id: "EA-JP-044/ref",
      dimension: null,
      source: "feedback",
      created_at: "2026-12-25T07:00:00+00:00",
      undone_at: undone,
    }) as unknown as SignalRow;
  const rows = [
    row("s1", "positive"),
    row("s2", "crave"),
    row("s3", "would_order"),
    row("s4", "wouldnt_order"),
    row("s5", "negative", "2026-12-25T08:00:00+00:00"),
    row("s6", "crave", "2026-12-25T08:00:00+00:00"),
  ];

  it("by default returns only the kinds the engine replays (no crave, would_order, wouldnt_order)", async () => {
    const kinds = (await listSignals(fakeClient(rows), USER)).map((s) => s.kind);
    expect(kinds).toEqual(["positive"]);
  });

  it("with includeUndone (the profile replay with asOf) too", async () => {
    const kinds = (await listSignals(fakeClient(rows), USER, { includeUndone: true })).map((s) => s.kind).sort();
    expect(kinds).toEqual(["negative", "positive"]);
  });
});
