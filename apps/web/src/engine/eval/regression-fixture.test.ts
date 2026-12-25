// Issue #246 (AC-12-21): checks on the synthetic regression fixture (tests/taste/regression-fixtures.ts), so the
// regression tests fail only for the missing checks, never for a fixture slip. These use the real taste engine
// (replay, scoreDish, aromaOf) and pass before the regression module exists. The hand arithmetic is in the fixture
// header.
import { describe, expect, it } from "vitest";

import { SLOT_NAMES } from "../config/taste-constants";
import { aromaOf, createProfile, replay, scoreDish, type TasteProfile } from "../taste";
import {
  BENCHMARK_EXPECTED,
  BENCHMARK_ROWS,
  BASE_ROWS,
  CR_1,
  CR_2,
  CR_3,
  EVENTS,
  HIGH,
  HOMES,
  LOW,
  WN_1,
  WN_2,
  WN_3,
  WO_1,
  WO_2,
  WO_3,
  regressionCatalog,
} from "../../../tests/taste/regression-fixtures";

const catalog = regressionCatalog();
const profile: TasteProfile = replay(createProfile({ home_countries: HOMES }), EVENTS, catalog);
const score = (id: string) => scoreDish(catalog.get(id)!, profile, catalog).score;

describe("regression fixture: hand-computed scores (score = 0.4 + 0.466667 ovL - 0.02 ovN - penalty)", () => {
  it("matches the hand arithmetic for every labelled row and filler", () => {
    const expected: [string, number][] = [
      [CR_1.version_id, 0.838667],
      [CR_2.version_id, 0.773333],
      [CR_3.version_id, 0.717333],
      [WO_1.version_id, 0.633333],
      [WO_2.version_id, 0.568],
      [WO_3.version_id, 0.512],
      [WN_1.version_id, 0.1182],
      [WN_2.version_id, 0.114],
      [WN_3.version_id, 0.1344],
      ...HIGH.map((d): [string, number] => [d.version_id, 0.745333]),
      ...LOW.map((d): [string, number] => [d.version_id, 0.428]),
      ...BENCHMARK_ROWS.map((d): [string, number] => [d.version_id, 0.4]),
    ];
    for (const [id, s] of expected) expect(score(id), id).toBeCloseTo(s, 5);
  });

  it("orders the groups CR_1 > CR_2 > HIGH > CR_3 > WO_1 > WO_2 > WO_3 > LOW > benchmarks > WN_3 > WN_1 > WN_2", () => {
    const order = [CR_1, CR_2, HIGH[0], CR_3, WO_1, WO_2, WO_3, LOW[0], BENCHMARK_ROWS[0], WN_3, WN_1, WN_2];
    for (let i = 1; i < order.length; i += 1) {
      expect(score(order[i - 1].version_id), order[i].version_id).toBeGreaterThan(score(order[i].version_id));
    }
  });

  it("the profile has one anchor (LOVE) and one downranked dish (NO)", () => {
    expect(profile.anchors.map((a) => a.version_id)).toEqual(["rg_love/common"]);
    expect(profile.downranked).toEqual(["rg_no/common"]);
  });
});

describe("regression fixture: rows", () => {
  it("version ids, concepts and families are unique (benchmark versions share a concept on purpose)", () => {
    const ids = BASE_ROWS.map((d) => d.version_id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(BASE_ROWS.map((d) => d.family)).size).toBe(BASE_ROWS.length);
    // 2 paella versions and 3 guo bao rou versions: 5 rows, 2 concepts, so 3 fewer concepts than rows.
    expect(new Set(BASE_ROWS.map((d) => d.concept_id)).size).toBe(BASE_ROWS.length - 3);
  });

  it("each benchmark concept has exactly one common version", () => {
    const common = BENCHMARK_ROWS.filter((d) => d.is_common_version).map((d) => d.version_id);
    expect(common.sort()).toEqual(["bm_guo_bao_rou/classic", "bm_mala_xiang_guo/common", "bm_paella/seafood", "bm_tom_yum_goong/clear"]);
  });

  it("the recorded benchmark slots agree with the rows today (aroma from aromaOf, the rest as stored)", () => {
    expect(BENCHMARK_ROWS).toHaveLength(7);
    for (const row of BENCHMARK_ROWS) {
      const expected = BENCHMARK_EXPECTED[row.version_id];
      expect(expected, row.version_id).toBeDefined();
      for (const s of SLOT_NAMES) {
        const actual = s === "aroma" ? aromaOf(row.flavour_sources) : [row.slots[s]];
        expect(actual, `${row.version_id} ${s}`).toEqual(expected[s]);
      }
    }
  });
});
