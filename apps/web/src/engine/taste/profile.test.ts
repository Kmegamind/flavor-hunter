// Issue #242: taste-model profile state (AC-12-01), events on a version id (AC-12-02), no averaged layer-1
// value (AC-12-03). Spec: docs/features/12-taste-model.md.
import { describe, expect, it } from "vitest";

import { A1, A2, A3, HOT, MAPO_SICHUAN, N1, catalogOf } from "../../../tests/taste/fixtures";
import { FLAVOUR_DIMENSIONS } from "../types";
import { applyEvent, createProfile, replay, type TasteEvent } from "./index";

const PROFILE_FIELDS = [
  "home_countries",
  "region_baseline",
  "anchors",
  "answers",
  "ceilings",
  "avoid_ingredients",
  "downranked",
  "excluded",
  "p_eaten_adj",
  "version_choice",
];

const catalog = catalogOf();

describe("createProfile (AC-12-01)", () => {
  it("has every field of the profile state", () => {
    const p = createProfile({ home_countries: ["CN"] });
    for (const f of PROFILE_FIELDS) expect(p, f).toHaveProperty(f);
  });

  it("keeps home_countries as a list, so a user can pick several homes", () => {
    expect(createProfile({ home_countries: ["CN", "MY"] }).home_countries).toEqual(["CN", "MY"]);
    expect(createProfile({ home_countries: [] }).home_countries).toEqual([]);
  });

  it("starts with no anchors, answers, ceilings, avoid ingredients, down-ranks, exclusions or version choices", () => {
    const p = createProfile({ home_countries: ["CN"] });
    expect(p.anchors).toEqual([]);
    expect(p.answers).toEqual({});
    expect(p.ceilings).toEqual({});
    expect(p.avoid_ingredients).toEqual([]);
    expect(p.downranked).toEqual([]);
    expect(p.excluded).toEqual([]);
    expect(p.version_choice).toEqual({});
  });

  it("stores region_baseline per home country as given (a reference only)", () => {
    const offsets = Object.fromEntries(FLAVOUR_DIMENSIONS.map((d) => [d, 0.01]));
    const p = createProfile({ home_countries: ["CN"], region_baseline: { CN: offsets } });
    expect(p.region_baseline).toEqual({ CN: offsets });
  });

  it("region_baseline never moves the profile's scoring fields", () => {
    const offsets = Object.fromEntries(FLAVOUR_DIMENSIONS.map((d) => [d, 0.3]));
    const withBaseline = createProfile({ home_countries: ["CN"], region_baseline: { CN: offsets } });
    const without = createProfile({ home_countries: ["CN"] });
    expect({ ...withBaseline, region_baseline: null }).toEqual({ ...without, region_baseline: null });
  });

  it("is plain JSON (round-trips through JSON.stringify)", () => {
    const p = replay(
      createProfile({ home_countries: ["CN"] }),
      [
        { kind: "answer", version_id: A1.version_id, answer: "crave" },
        { kind: "answer", version_id: HOT.version_id, answer: "wouldnt_order", chips: [{ kind: "too_much", dim: "chili_heat" }] },
      ],
      catalog,
    );
    expect(JSON.parse(JSON.stringify(p))).toEqual(p);
  });
});

describe("events reference a version id (AC-12-02)", () => {
  const base = createProfile({ home_countries: ["CN"] });
  const unknownIds = ["mapo", "no-such/dish", ""];

  it.each(unknownIds)("rejects an answer on %j, which is not a version row in the catalog", (id) => {
    expect(() => applyEvent(base, { kind: "answer", version_id: id, answer: "crave" }, catalog)).toThrow();
  });

  it.each(["favourite", "eat_this", "cooked", "saved"] as const)("rejects %s on a concept id", (kind) => {
    expect(() => applyEvent(base, { kind, version_id: "mapo" } as TasteEvent, catalog)).toThrow();
  });

  it("rejects a list move on a concept id", () => {
    expect(() => applyEvent(base, { kind: "list_move", version_id: "mapo", to: "crave" }, catalog)).toThrow();
  });

  it("keys anchors and answers by the version id", () => {
    const p = applyEvent(base, { kind: "answer", version_id: MAPO_SICHUAN.version_id, answer: "crave" }, catalog);
    expect(p.anchors.map((a) => a.version_id)).toEqual(["mapo/sichuan"]);
    expect(Object.keys(p.answers)).toEqual(["mapo/sichuan"]);
  });
});

describe("no averaged layer-1 value (AC-12-03)", () => {
  const events: TasteEvent[] = [
    { kind: "favourite", version_id: A2.version_id },
    { kind: "answer", version_id: A1.version_id, answer: "crave" },
    { kind: "answer", version_id: A3.version_id, answer: "would_order" },
    { kind: "answer", version_id: N1.version_id, answer: "wouldnt_order" },
    { kind: "answer", version_id: HOT.version_id, answer: "wouldnt_order", chips: [{ kind: "too_much", dim: "sweet" }] },
  ];
  const offsets = Object.fromEntries(FLAVOUR_DIMENSIONS.map((d) => [d, 0.02]));
  const p = replay(createProfile({ home_countries: ["CN"], region_baseline: { CN: offsets } }), events, catalog);

  function keysDeep(x: unknown, path = ""): string[] {
    if (!x || typeof x !== "object") return [];
    return Object.entries(x).flatMap(([k, v]) => [`${path}${k}`, ...keysDeep(v, `${path}${k}.`)]);
  }

  it("has no sweet spot, mean, average or centroid field anywhere", () => {
    for (const k of keysDeep(p)) expect(k).not.toMatch(/sweet_?spot|mean|average|avg|centroid|fit/i);
  });

  it("holds a full 17-dim vector only in region_baseline (the reference)", () => {
    const vectors: string[] = [];
    (function walk(x: unknown, path: string) {
      if (!x || typeof x !== "object") return;
      if (FLAVOUR_DIMENSIONS.every((d) => d in (x as object))) vectors.push(path);
      for (const [k, v] of Object.entries(x)) walk(v, path ? `${path}.${k}` : k);
    })(p, "");
    expect(vectors).toEqual(["region_baseline.CN"]);
  });

  it("anchors keep the version id and weight only, not copies of the dish's layer-1 values", () => {
    for (const a of p.anchors) expect(Object.keys(a).sort()).toEqual(["version_id", "weight"]);
  });
});
