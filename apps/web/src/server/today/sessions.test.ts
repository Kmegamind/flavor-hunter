/**
 * Issue #63: the stored shape of today_sessions.picks (supabase/migrations/20261218160000_user_activity_tables.sql):
 * [{"slot", "segment", "dish_id", "tag"}], tag one of taste_of_home / loved / new_for_you or null.
 */
import { describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { fromStoredTag, parseStoredPicks, toStoredPicks, toStoredTag } from "./sessions";

describe("stored tags", () => {
  it("maps the engine's context tags to the documented stored values and back", () => {
    expect(toStoredTag("taste_of_home")).toBe("taste_of_home");
    expect(toStoredTag("you_loved_this")).toBe("loved");
    expect(toStoredTag("new_for_you")).toBe("new_for_you");
    expect(toStoredTag(null)).toBeNull();
    expect(fromStoredTag("loved")).toBe("you_loved_this");
    expect(fromStoredTag("taste_of_home")).toBe("taste_of_home");
    expect(fromStoredTag(null)).toBeNull();
  });
});

describe("parseStoredPicks", () => {
  it("reads the documented JSON shape", () => {
    const stored = [
      { slot: 1, segment: "cook", dish_id: "EA-JP-001/ref", tag: "taste_of_home" },
      { slot: 4, segment: "eat", dish_id: "EU-NL-002/ref", tag: null },
    ];
    expect(parseStoredPicks(stored)).toEqual([
      { slot: 1, segment: "cook", dishId: "EA-JP-001/ref", tag: "taste_of_home" },
      { slot: 4, segment: "eat", dishId: "EU-NL-002/ref", tag: null },
    ]);
  });

  it("round-trips through toStoredPicks", () => {
    const picks = [{ slot: 2, segment: "cook" as const, dishId: "X/ref", tag: "loved" as const }];
    expect(parseStoredPicks(toStoredPicks(picks))).toEqual(picks);
  });

  it("drops entries it cannot read instead of guessing", () => {
    expect(
      parseStoredPicks([
        { slot: 9, segment: "cook", dish_id: "A/ref", tag: null },
        { slot: 1, segment: "brunch", dish_id: "B/ref", tag: null },
        { slot: 2, segment: "eat", dish_id: "", tag: null },
        { slot: 3, segment: "eat", dish_id: "C/ref", tag: "spicy" },
        "junk",
        { slot: 5, segment: "eat", dish_id: "D/ref" },
      ]),
    ).toEqual([
      { slot: 3, segment: "eat", dishId: "C/ref", tag: null },
      { slot: 5, segment: "eat", dishId: "D/ref", tag: null },
    ]);
  });

  it("reads anything that is not an array as no picks", () => {
    expect(parseStoredPicks(null)).toEqual([]);
    expect(parseStoredPicks({})).toEqual([]);
  });
});
