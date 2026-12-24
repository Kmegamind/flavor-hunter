// Issue #242: every taste-model constant comes from the constants table in docs/features/12-taste-model.md, through
// one config module (src/engine/config/taste-constants.ts) that also carries the engine version and marks the
// provisional rows (AC-12-13, AC-12-14, AC-12-15, AC-11-23).
//
// The table is parsed from the markdown file, so a value changed in either place (doc or code) fails here.
// Parsing rules: a row "A / B / C" with value "x / y / z" gives A = x, B = y, C = z; "−" is a minus sign; the
// SLOT_WEIGHTS row "pattern × carrier 1.0, ..." gives keys with " × " written as "_" (pattern_carrier);
// any other single-name row whose value cell holds commas ("0.35, 0.65", DIM_BIN_EDGES) is a list of numbers;
// a row is provisional when its provenance cell starts with "**Provisional".
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { FLAVOUR_DIMENSIONS } from "../types";
import * as config from "./taste-constants";
import {
  BINNED_DIMENSIONS,
  CEILING_DIMENSIONS,
  CLOSENESS_DIMENSIONS,
  PROVISIONAL_CONSTANTS,
  TASTE_CONSTANTS,
  TASTE_ENGINE_VERSION,
} from "./taste-constants";

const repo = path.resolve(__dirname, "../../../../..");
const webSrc = path.resolve(__dirname, "../..");
const CONFIG_MODULE = path.join(webSrc, "engine/config/taste-constants.ts");

interface Row {
  names: string[];
  values: unknown[];
  provisional: boolean;
}

function parseNumber(cell: string): number {
  const n = Number(cell.trim().replace(/\u2212/g, "-").replace(/^\+/, ""));
  if (!Number.isFinite(n)) throw new Error(`constants table: "${cell}" is not a number`);
  return n;
}

/** The rows of the "## Constants" table in feature 12. */
function parseConstantsTable(markdown: string): Row[] {
  const start = markdown.indexOf("\n## Constants");
  if (start < 0) throw new Error("feature 12 has no ## Constants section");
  const end = markdown.indexOf("\n## ", start + 1);
  const section = markdown.slice(start, end < 0 ? undefined : end);
  const lines = section.split("\n").filter((l) => l.startsWith("|"));
  // lines[0] is the header, lines[1] the separator
  return lines.slice(2).map((line) => {
    const cells = line.split("|").slice(1, -1).map((c) => c.trim());
    const names = cells[0].split("/").map((n) => n.trim());
    const provisional = cells[3].startsWith("**Provisional");
    if (names.length === 1 && names[0] === "SLOT_WEIGHTS") {
      const weights: Record<string, number> = {};
      for (const part of cells[1].split(",")) {
        const m = part.trim().match(/^(.+?)\s+([+\-\u2212]?\d+(?:\.\d+)?)$/);
        if (!m) throw new Error(`constants table: cannot read slot weight "${part}"`);
        weights[m[1].replace(/\s*\u00d7\s*/g, "_").replace(/\s+/g, "_")] = parseNumber(m[2]);
      }
      return { names, values: [weights], provisional };
    }
    if (names.length === 1 && cells[1].includes(",")) {
      return { names, values: [cells[1].split(",").map(parseNumber)], provisional };
    }
    const values = cells[1].split("/").map(parseNumber);
    if (values.length !== names.length) throw new Error(`constants table: ${cells[0]} has ${values.length} values`);
    return { names, values, provisional };
  });
}

const ROWS = parseConstantsTable(readFileSync(path.join(repo, "docs/features/12-taste-model.md"), "utf8"));
const TABLE: Record<string, unknown> = Object.fromEntries(
  ROWS.flatMap((r) => r.names.map((n, i) => [n, r.values[i]] as const)),
);
const PROVISIONAL_IN_TABLE = ROWS.filter((r) => r.provisional).flatMap((r) => r.names);

describe("the constants table parser (guards this test itself)", () => {
  it("reads every row, including the paired rows and SLOT_WEIGHTS", () => {
    expect(ROWS.length).toBeGreaterThanOrEqual(25);
    expect(TABLE.W_CRAVE).toBe(1);
    expect(TABLE.V_CRAVE).toBe(1);
    expect(TABLE.V_LIKE).toBe(0.3);
    expect(TABLE.V_NO).toBe(-0.3);
    expect(TABLE.NO_IMPRESSION_MAX_REASKS).toBe(2);
    expect(TABLE.SLOT_WEIGHTS).toEqual({
      pattern_carrier: 1,
      main_plain: 1,
      pattern: 0.6,
      carrier: 0.6,
      main: 0.6,
      aroma: 0.6,
      texture: 0.3,
      format: 0.3,
    });
    expect(PROVISIONAL_IN_TABLE).toContain("W_LIKE");
    expect(PROVISIONAL_IN_TABLE).toContain("SALTY_CEIL_MARGIN");
    expect(PROVISIONAL_IN_TABLE).not.toContain("W_CRAVE");
  });

  it("reads the rows added on 2026-12-24: BITTER_LED_MIN (provisional) and DIM_BIN_EDGES as a list (not provisional)", () => {
    expect(TABLE.BITTER_LED_MIN).toBe(0.5);
    expect(TABLE.DIM_BIN_EDGES).toEqual([0.35, 0.65]);
    expect(PROVISIONAL_IN_TABLE).toContain("BITTER_LED_MIN");
    expect(PROVISIONAL_IN_TABLE).not.toContain("DIM_BIN_EDGES");
  });
});

describe("TASTE_CONSTANTS matches the feature 12 constants table", () => {
  it.each(Object.entries(TABLE))("%s has the value in the table", (name, value) => {
    expect((TASTE_CONSTANTS as Record<string, unknown>)[name]).toEqual(value);
  });

  it("holds exactly the names in the table, nothing hidden and nothing missing", () => {
    expect(Object.keys(TASTE_CONSTANTS).sort()).toEqual(Object.keys(TABLE).sort());
    expect(Object.keys(TASTE_CONSTANTS)).toContain("BITTER_LED_MIN");
    expect(Object.keys(TASTE_CONSTANTS)).toContain("DIM_BIN_EDGES");
  });

  it("is frozen, so no caller can change a constant at run time", () => {
    expect(Object.isFrozen(TASTE_CONSTANTS)).toBe(true);
    expect(Object.isFrozen(TASTE_CONSTANTS.SLOT_WEIGHTS)).toBe(true);
    expect(Object.isFrozen(TASTE_CONSTANTS.DIM_BIN_EDGES)).toBe(true);
  });

  it("marks exactly the provisional rows of the table (BITTER_LED_MIN yes, DIM_BIN_EDGES no)", () => {
    expect([...PROVISIONAL_CONSTANTS].sort()).toEqual([...PROVISIONAL_IN_TABLE].sort());
    expect([...PROVISIONAL_CONSTANTS]).toContain("BITTER_LED_MIN");
    expect([...PROVISIONAL_CONSTANTS]).not.toContain("DIM_BIN_EDGES");
  });

  it("keeps SALTY_CEIL_MARGIN above CEIL_MARGIN, as the table requires (AC-12-14)", () => {
    expect(TASTE_CONSTANTS.SALTY_CEIL_MARGIN).toBeGreaterThan(TASTE_CONSTANTS.CEIL_MARGIN);
  });

  it("is versioned with a non-empty engine version string (engine_version, AC-11-23)", () => {
    expect(typeof TASTE_ENGINE_VERSION).toBe("string");
    expect(TASTE_ENGINE_VERSION.trim().length).toBeGreaterThan(0);
  });
});

describe("layer-1 roles (AC-11-23, AC-12-13 to AC-12-15)", () => {
  it("closeness uses 14 dims: never salty (AC-12-14), bitter (ceiling only, AC-11-23) or serving_temp (no role)", () => {
    expect([...CLOSENESS_DIMENSIONS].sort()).toEqual(
      FLAVOUR_DIMENSIONS.filter((d) => !["salty", "bitter", "serving_temp"].includes(d)).sort(),
    );
  });

  it("every dim except serving_temp can carry a learned ceiling, salty and bitter included", () => {
    expect([...CEILING_DIMENSIONS].sort()).toEqual(FLAVOUR_DIMENSIONS.filter((d) => d !== "serving_temp").sort());
  });

  it("hardness and elasticity are binned by DIM_BIN_EDGES from the table (0.35, 0.65)", () => {
    expect([...BINNED_DIMENSIONS].sort()).toEqual(["elasticity", "hardness"]);
    expect(TASTE_CONSTANTS.DIM_BIN_EDGES).toEqual([0.35, 0.65]);
  });

  it("a separate DIM_BIN_EDGES export, if the module keeps one, is the same frozen object (no second literal)", () => {
    const separate = (config as unknown as Record<string, unknown>).DIM_BIN_EDGES;
    if (separate !== undefined) expect(separate).toBe(TASTE_CONSTANTS.DIM_BIN_EDGES);
  });
});

describe("one source for the constants (guard)", () => {
  function sourceFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const p = path.join(dir, name);
      if (statSync(p).isDirectory()) return sourceFiles(p);
      return /\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name) ? [p] : [];
    });
  }

  const names = Object.keys(TABLE);
  const tasteDir = path.join(webSrc, "engine/taste");

  it("the taste engine modules exist and import their constants from the config module", () => {
    const modules = sourceFiles(tasteDir);
    expect(modules.length).toBeGreaterThan(0);
    const importers = modules.filter((f) => /from\s+["'][./]*config\/taste-constants["']/.test(readFileSync(f, "utf8")));
    expect(importers.length).toBeGreaterThan(0);
  });

  it("the guard covers the rows added on 2026-12-24", () => {
    expect(names).toContain("BITTER_LED_MIN");
    expect(names).toContain("DIM_BIN_EDGES");
  });

  it("no module outside the config module declares a constant of the table again (numbers, objects, lists)", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(webSrc)) {
      if (file === CONFIG_MODULE) continue;
      const text = readFileSync(file, "utf8");
      for (const n of names) {
        const declared = new RegExp(`\\b(?:const|let|var)\\s+${n}\\b`);
        // `(?<!\.)`: a read such as `K.SALTY_CEIL_MARGIN : 0` (a ternary) is not a declaration
        const assignedNumber = new RegExp(`(?<!\\.)\\b${n}\\s*[:=]\\s*[-+]?(?:\\d|\\.\\d)`);
        const assignedObject = new RegExp(`(?<!\\.)\\b${n}\\s*[:=]\\s*(?:Object\\.freeze\\()?[{[]`);
        if (declared.test(text) || assignedNumber.test(text) || assignedObject.test(text)) {
          offenders.push(`${path.relative(webSrc, file)}: ${n}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
