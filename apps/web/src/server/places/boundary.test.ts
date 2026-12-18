/**
 * Issue #55, AC-06-12 boundary: no screen builds its own place name. Every place name shown comes from the
 * `places` table's display_name, read by src/server/places/places.ts (placeName / getPlaces) and passed on as-is by
 * the few server mappers that turn a place row into `{ iso2, displayName, flag }`. This test scans the app source
 * (tests excluded) for the ways a component could format a name itself.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const SRC = path.resolve(__dirname, "../..");

/** The only reader of the places table's names. */
const PLACES_READER = "server/places/places.ts";
/** Server code that maps a place row to `{ iso2, displayName, flag }` without changing the name. */
const ROW_MAPPERS = new Set([
  PLACES_READER,
  "server/search/places.ts",
  "server/search/handlers.ts",
  "server/ai/lookup/lookup.ts",
]);

/**
 * Every display-name override and search alias in the places data (data/seed/places/place_overrides.csv); none may
 * be written into app code. Read from the data, so this test names no place itself.
 */
const OVERRIDES_CSV = path.resolve(SRC, "../../../data/seed/places/place_overrides.csv");

function csvFields(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (const ch of line) {
    if (ch === '"') quoted = !quoted;
    else if (ch === "," && !quoted) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

function overrideNames(): string[] {
  const [header, ...rows] = readFileSync(OVERRIDES_CSV, "utf8").trim().split("\n");
  const cols = csvFields(header);
  const name = cols.indexOf("display_name");
  const alts = cols.indexOf("alt_names");
  return rows.flatMap((r) => {
    const f = csvFields(r);
    return [f[name], ...f[alts].split(";")].map((s) => s.trim()).filter((s) => s.length > 3);
  });
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const HARD_CODED_NAMES = new RegExp(`\\b(${overrideNames().map(escapeRe).join("|")})\\b`);

function stripComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/.*$/gm, "$1");
}

/** Every way `code` (the file `rel`, relative to src/) could build a place name on its own. */
function placeNameViolations(rel: string, source: string): string[] {
  const code = stripComments(source);
  const out: string[] = [];
  for (const line of code.split("\n")) {
    if (/["']places["']/.test(line) && /display_name/.test(line) && rel !== PLACES_READER) {
      out.push(`${rel}: reads places.display_name outside ${PLACES_READER}`);
    }
  }
  if (/flag_emoji/.test(code) && !ROW_MAPPERS.has(rel)) {
    out.push(`${rel}: maps a place row itself; use a PlaceHit from the search or placeName()`);
  }
  if (/Intl\s*\.\s*DisplayNames/.test(code)) out.push(`${rel}: Intl.DisplayNames builds a place name from a code`);
  if (/0x1f1e6|127462|\\u\{1f1e6\}|\\ud83c\\udde6/i.test(code)) {
    out.push(`${rel}: builds a flag from regional indicator code points`);
  }
  if (/\b[A-Z]{2}\s*:\s*["'`][A-Z][a-z]/.test(code)) out.push(`${rel}: a code-to-name map`);
  const name = HARD_CODED_NAMES.exec(code);
  if (name) out.push(`${rel}: hard-coded place name "${name[1]}"`);
  return out;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx)$/.test(e.name) && !/\.test\.(ts|tsx)$/.test(e.name) ? [full] : [];
  });
}

describe("place names (AC-06-12)", () => {
  it("no app source formats a place name outside placeName() and the place row mappers", () => {
    const files = sourceFiles(SRC);
    expect(files.length).toBeGreaterThan(50);
    const violations = files.flatMap((f) =>
      placeNameViolations(path.relative(SRC, f).split(path.sep).join("/"), readFileSync(f, "utf8")),
    );
    expect(violations).toEqual([]);
  });

  it("the onboarding home step is scanned and shows names from the place search only", () => {
    const step = readFileSync(path.join(SRC, "features/onboarding/home/home-step.tsx"), "utf8");
    expect(placeNameViolations("features/onboarding/home/home-step.tsx", step)).toEqual([]);
    expect(step).toMatch(/\.displayName\b/);
  });

  it("catches each kind of home-made place name", () => {
    const bad: Record<string, string> = {
      table: `client.from("places").select("iso2, display_name")`,
      row: `const name = row.flag_emoji + " " + row.display_name;`,
      intl: `new Intl.DisplayNames(["en"], { type: "region" }).of(code)`,
      flag: `String.fromCodePoint(0x1F1E6 + code.charCodeAt(0) - 65)`,
      map: `const NAMES = { RU: "Russia" };`,
      literal: `<span>Holland</span>`,
    };
    for (const [kind, code] of Object.entries(bad)) {
      expect(placeNameViolations("features/x.tsx", code), kind).not.toEqual([]);
    }
    // Comments may name places (documentation), and the reader itself may read the column.
    expect(placeNameViolations("features/x.tsx", `// "Korea" finds South Korea`)).toEqual([]);
    expect(placeNameViolations(PLACES_READER, `readAll(r, "places", "iso2, display_name, flag_emoji")`)).toEqual([]);
  });
});
