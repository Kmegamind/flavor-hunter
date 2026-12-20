/**
 * Band-and-rank annotation (owner decision 2026-12-20, feature 11, AC-11-34): the derived score, the band and
 * ordering reducer, and the resume rule (the first dimension without a saved answer).
 */
import { describe, expect, it } from "vitest";

import {
  BAND_RANK_DIMENSIONS,
  BANDS,
  bandOfScore,
  bandRankReducer,
  bandsToOrder,
  deriveScore,
  emptyBandRank,
  isPlaced,
  nextDimension,
  toBandAnswers,
  type BandRankState,
} from "./band-rank";
import { ANNOTATION_DIMENSIONS, SERVING_TEMPERATURE_KEY } from "./rubric";

describe("deriveScore", () => {
  it("gives None 0 and Extreme 10, whatever the position", () => {
    expect(deriveScore("none", null, null)).toBe(0);
    expect(deriveScore("extreme", null, null)).toBe(10);
  });

  it("gives a lone dish in a band the middle of the band", () => {
    expect(deriveScore("little", 0, 1)).toBe(2);
    expect(deriveScore("clear", 0, 1)).toBe(5);
    expect(deriveScore("strong", 0, 1)).toBe(8);
  });

  it("spreads n ordered dishes evenly from the top of the band (most) to the bottom", () => {
    expect([0, 1, 2].map((i) => deriveScore("strong", i, 3))).toEqual([9, 8, 7]);
    expect([0, 1].map((i) => deriveScore("little", i, 2))).toEqual([3, 1]);
    const four = [0, 1, 2, 3].map((i) => deriveScore("clear", i, 4));
    expect(four[0]).toBe(6);
    expect(four[1]).toBeCloseTo(5 + 1 / 3, 10);
    expect(four[2]).toBeCloseTo(4 + 2 / 3, 10);
    expect(four[3]).toBe(4);
  });

  it("refuses a position outside the band or an ordered band without a position", () => {
    expect(() => deriveScore("clear", 3, 3)).toThrow();
    expect(() => deriveScore("clear", -1, 3)).toThrow();
    expect(() => deriveScore("clear", null, null)).toThrow();
    expect(() => deriveScore("clear", 0, 0)).toThrow();
    expect(() => deriveScore("none", 0, 2)).toThrow();
  });
});

describe("bands", () => {
  it("are None 0, A little 1-3, Clear 4-6, Strong 7-9, Extreme 10", () => {
    expect(BANDS.map((b) => [b.key, b.label, b.lo, b.hi, b.ordered])).toEqual([
      ["none", "None", 0, 0, false],
      ["little", "A little", 1, 3, true],
      ["clear", "Clear", 4, 6, true],
      ["strong", "Strong", 7, 9, true],
      ["extreme", "Extreme", 10, 10, false],
    ]);
  });

  it("place an anchor score in its band", () => {
    expect([0, 1, 2, 3, 4, 6, 7, 9, 10].map(bandOfScore)).toEqual([
      "none",
      "little",
      "little",
      "little",
      "clear",
      "clear",
      "strong",
      "strong",
      "extreme",
    ]);
  });
});

describe("bandRankReducer", () => {
  const ids = ["a", "b", "c", "d"];
  const run = (...actions: Parameters<typeof bandRankReducer>[1][]): BandRankState =>
    actions.reduce(bandRankReducer, emptyBandRank());

  it("puts dishes in bands, keeping the order they were placed in", () => {
    const s = run(
      { type: "place", dishId: "c", choice: "strong" },
      { type: "place", dishId: "a", choice: "strong" },
      { type: "place", dishId: "b", choice: "none" },
      { type: "place", dishId: "d", choice: "cant_judge" },
    );
    expect(s.order.strong).toEqual(["c", "a"]);
    expect(s.order.none).toEqual(["b"]);
    expect(s.choice).toEqual({ c: "strong", a: "strong", b: "none", d: "cant_judge" });
    expect(isPlaced(s, ids)).toBe(true);
    expect(isPlaced(s, [...ids, "e"])).toBe(false);
  });

  it("moves a dish out of its old band when it is placed again, and clears it", () => {
    const s = run(
      { type: "place", dishId: "a", choice: "clear" },
      { type: "place", dishId: "b", choice: "clear" },
      { type: "place", dishId: "a", choice: "strong" },
    );
    expect(s.order.clear).toEqual(["b"]);
    expect(s.order.strong).toEqual(["a"]);
    const cleared = bandRankReducer(s, { type: "place", dishId: "b", choice: null });
    expect(cleared.order.clear).toEqual([]);
    expect(cleared.choice.b).toBeUndefined();
  });

  it("moves a dish up and down inside its band, and does nothing at the ends", () => {
    let s = run(
      { type: "place", dishId: "a", choice: "clear" },
      { type: "place", dishId: "b", choice: "clear" },
      { type: "place", dishId: "c", choice: "clear" },
    );
    s = bandRankReducer(s, { type: "move", dishId: "c", direction: "up" });
    expect(s.order.clear).toEqual(["a", "c", "b"]);
    s = bandRankReducer(s, { type: "move", dishId: "a", direction: "down" });
    expect(s.order.clear).toEqual(["c", "a", "b"]);
    expect(bandRankReducer(s, { type: "move", dishId: "c", direction: "up" })).toBe(s);
    expect(bandRankReducer(s, { type: "move", dishId: "b", direction: "down" })).toBe(s);
    expect(bandRankReducer(s, { type: "move", dishId: "zz", direction: "down" })).toBe(s);
  });

  it("asks for an order only in A little, Clear and Strong with 2 or more dishes", () => {
    const s = run(
      { type: "place", dishId: "a", choice: "none" },
      { type: "place", dishId: "b", choice: "none" },
      { type: "place", dishId: "c", choice: "clear" },
      { type: "place", dishId: "d", choice: "strong" },
      { type: "place", dishId: "e", choice: "strong" },
      { type: "place", dishId: "f", choice: "extreme" },
      { type: "place", dishId: "g", choice: "extreme" },
    );
    expect(bandsToOrder(s)).toEqual(["strong"]);
  });

  it("turns the bands and order into raw answers with the derived score; can't judge sends nothing", () => {
    const s = run(
      { type: "place", dishId: "a", choice: "strong" },
      { type: "place", dishId: "b", choice: "strong" },
      { type: "place", dishId: "c", choice: "strong" },
      { type: "place", dishId: "d", choice: "clear" },
      { type: "place", dishId: "e", choice: "none" },
      { type: "place", dishId: "f", choice: "extreme" },
      { type: "place", dishId: "g", choice: "cant_judge" },
      { type: "move", dishId: "c", direction: "up" },
    );
    expect(toBandAnswers(s)).toEqual([
      { dishId: "e", band: "none", position: null, bandSize: null },
      { dishId: "d", band: "clear", position: 0, bandSize: 1 },
      { dishId: "a", band: "strong", position: 0, bandSize: 3 },
      { dishId: "c", band: "strong", position: 1, bandSize: 3 },
      { dishId: "b", band: "strong", position: 2, bandSize: 3 },
      { dishId: "f", band: "extreme", position: null, bandSize: null },
    ]);
  });
});

describe("dimension order and resume", () => {
  it("is the 16 rubric dimensions in rubric order, then serving temperature", () => {
    expect(BAND_RANK_DIMENSIONS).toEqual([...ANNOTATION_DIMENSIONS.map((d) => d.key), SERVING_TEMPERATURE_KEY]);
    expect(BAND_RANK_DIMENSIONS).toHaveLength(17);
  });

  it("resumes at the first dimension without a saved answer, or null when all are done", () => {
    expect(nextDimension([])).toBe(BAND_RANK_DIMENSIONS[0]);
    expect(nextDimension([BAND_RANK_DIMENSIONS[0], BAND_RANK_DIMENSIONS[2]])).toBe(BAND_RANK_DIMENSIONS[1]);
    expect(nextDimension([...BAND_RANK_DIMENSIONS])).toBeNull();
  });
});
