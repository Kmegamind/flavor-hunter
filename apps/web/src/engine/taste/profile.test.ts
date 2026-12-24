// Issue #242: taste-model profile state (AC-12-01), events on a version id (AC-12-02), no averaged layer-1
// value (AC-12-03). Spec: docs/features/12-taste-model.md. Synthetic fixture only (tests/taste/fixtures.ts).
import { describe, expect, it } from "vitest";

import { A1, A2, A3, HOT, MAPO_HOME, MAPO_SICHUAN, N1, catalogOf } from "../../../tests/taste/fixtures";
import { FLAVOUR_DIMENSIONS } from "../types";
import { applyAnswer, createProfile, replay, type TasteEvent, type TasteProfile } from "./index";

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

/** The ceiling on `dim`, or null when none is set ("value or none", AC-12-01). */
function ceilingValue(p: TasteProfile, dim: string): number | null {
  const c = (p.ceilings as unknown as Record<string, { value: number | null } | null | undefined>)[dim];
  return c?.value ?? null;
}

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
    for (const d of FLAVOUR_DIMENSIONS) expect(ceilingValue(p, d), d).toBeNull();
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

  it("region_baseline never moves any other profile field", () => {
    const offsets = Object.fromEntries(FLAVOUR_DIMENSIONS.map((d) => [d, 0.3]));
    const events: TasteEvent[] = [
      { kind: "answer", version_id: A1.version_id, answer: "crave" },
      { kind: "answer", version_id: HOT.version_id, answer: "wouldnt_order", chips: [{ kind: "too_much", dim: "chili_heat" }] },
    ];
    const withBaseline = replay(createProfile({ home_countries: ["CN"], region_baseline: { CN: offsets } }), events, catalog);
    const without = replay(createProfile({ home_countries: ["CN"] }), events, catalog);
    expect({ ...withBaseline, region_baseline: null }).toEqual({ ...without, region_baseline: null });
  });

  it("is plain JSON (round-trips through JSON.stringify)", () => {
    const p = replay(
      createProfile({ home_countries: ["CN"] }),
      [
        { kind: "answer", version_id: A1.version_id, answer: "crave" },
        { kind: "answer", version_id: HOT.version_id, answer: "wouldnt_order", chips: [{ kind: "too_much", dim: "chili_heat" }] },
        { kind: "answer", version_id: N1.version_id, answer: "no_impression" },
      ],
      catalog,
    );
    expect(JSON.parse(JSON.stringify(p))).toEqual(p);
  });
});

describe("every event references a version id (AC-12-02)", () => {
  const base = createProfile({ home_countries: ["CN"] });
  const notVersionIds = ["mapo", "no-such/dish", ""];

  it.each(notVersionIds)("rejects an answer on %j, which is not a version row in the catalog", (id) => {
    expect(() => applyAnswer(base, { kind: "answer", version_id: id, answer: "crave" }, catalog)).toThrow();
  });

  it.each(["favourite", "eat_this", "cooked", "saved"] as const)("rejects %s on a concept id", (kind) => {
    expect(() => applyAnswer(base, { kind, version_id: "mapo" }, catalog)).toThrow();
  });

  it("rejects a list move on a concept id", () => {
    expect(() => applyAnswer(base, { kind: "list_move", version_id: "mapo", to: "crave" }, catalog)).toThrow();
  });

  it("rejects a Not the version I know chip whose other version is a concept id", () => {
    expect(() =>
      applyAnswer(
        base,
        {
          kind: "answer",
          version_id: MAPO_SICHUAN.version_id,
          answer: "wouldnt_order",
          chips: [{ kind: "not_my_version", other_version_id: "mapo" }],
        },
        catalog,
      ),
    ).toThrow();
  });

  it("keys anchors, answers and version_choice by version id", () => {
    const p = applyAnswer(base, { kind: "answer", version_id: MAPO_SICHUAN.version_id, answer: "crave" }, catalog);
    expect(p.anchors.map((a) => a.version_id)).toEqual(["mapo/sichuan"]);
    expect(Object.keys(p.answers)).toEqual(["mapo/sichuan"]);
    const q = applyAnswer(
      base,
      {
        kind: "answer",
        version_id: MAPO_SICHUAN.version_id,
        answer: "wouldnt_order",
        chips: [{ kind: "not_my_version", other_version_id: MAPO_HOME.version_id }],
      },
      catalog,
    );
    expect(Object.values(q.version_choice)).toEqual([MAPO_HOME.version_id]);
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

  function keysDeep(x: unknown, at = ""): string[] {
    if (!x || typeof x !== "object") return [];
    return Object.entries(x).flatMap(([k, v]) => [`${at}${k}`, ...keysDeep(v, `${at}${k}.`)]);
  }

  it("has no sweet spot, mean, average or centroid field anywhere", () => {
    for (const k of keysDeep(p)) expect(k).not.toMatch(/sweet_?spot|mean|average|avg|centroid|band/i);
  });

  it("holds a numeric 17-dim vector only in region_baseline (the reference)", () => {
    const vectors: string[] = [];
    (function walk(x: unknown, at: string) {
      if (!x || typeof x !== "object") return;
      const o = x as Record<string, unknown>;
      if (FLAVOUR_DIMENSIONS.every((d) => typeof o[d] === "number")) vectors.push(at);
      for (const [k, v] of Object.entries(o)) walk(v, at ? `${at}.${k}` : k);
    })(p, "");
    expect(vectors).toEqual(["region_baseline.CN"]);
  });

  it("anchors keep the version id and weight only, not copies of the dish's layer-1 values", () => {
    expect(p.anchors).toHaveLength(3);
    for (const a of p.anchors) expect(Object.keys(a).sort()).toEqual(["version_id", "weight"]);
  });
});
