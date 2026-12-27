import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Issue #226: the motion tokens that `confirm` (Eat this check draw-on) and `stamp-in` (new stamp ring) use, DESIGN 7
 * "New motion tokens" and 4.5 (AC-02-35, AC-06-05). Each is defined once in tokens.css with the DESIGN value, has one
 * value for light and dark (motion does not change with the theme), and is listed in docs/design/token-map.json and
 * in a DESIGN 4.5 table row, so `node docs/design/check_tokens.mjs` (tokens.test.ts) keeps all four in step.
 * Issue #230 adds `--duration-press` (400ms, motion 11 `stamp-press`, AC-06-18) to the same checks.
 */
const root = path.resolve(__dirname, "../../../..");
const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");

const MOTION_TOKENS = {
  "--ease-emphasized": "cubic-bezier(0.2, 0, 0, 1)",
  "--duration-confirm": "300ms",
  "--duration-stamp": "450ms",
  "--duration-press": "400ms",
} as const;

const norm = (v: string) => v.replace(/\s+/g, "").toLowerCase();
const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

/** tokens.css split into the dark-scheme block and the rest (light / theme-independent). */
function cssBlocks(): { light: string; dark: string } {
  const text = stripComments(read("apps/web/src/app/tokens.css"));
  const start = text.search(/@media\s*\(prefers-color-scheme:\s*dark\)\s*\{/);
  if (start < 0) return { light: text, dark: "" };
  let i = text.indexOf("{", start) + 1;
  let depth = 1;
  const from = i;
  while (depth > 0 && i < text.length) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}") depth--;
    i++;
  }
  return { light: text.slice(0, start) + text.slice(i), dark: text.slice(from, i - 1) };
}

function declared(css: string, token: string): string[] {
  const re = new RegExp(`${token.replace(/[-]/g, "\\-")}\\s*:\\s*([^;{}]+);`, "g");
  return [...css.matchAll(re)].map((m) => m[1].trim());
}

describe("motion tokens for `confirm` and `stamp-in` (DESIGN 7, 4.5; AC-02-35, AC-06-05)", () => {
  const { light, dark } = cssBlocks();
  const map = JSON.parse(read("docs/design/token-map.json")) as { tokens?: Record<string, Record<string, string>> } &
    Record<string, unknown>;
  const mapTokens = (map.tokens ?? map) as Record<string, Record<string, string> | undefined>;
  const design = read("docs/DESIGN.md");

  for (const [token, value] of Object.entries(MOTION_TOKENS)) {
    it(`${token} is ${value} in tokens.css, the same in light and dark`, () => {
      const lightValues = declared(light, token);
      expect(lightValues, `${token} is not declared in tokens.css`).toHaveLength(1);
      expect(norm(lightValues[0])).toBe(norm(value));
      // Dark mode either inherits it or restates the same value.
      for (const v of declared(dark, token)) expect(norm(v)).toBe(norm(value));
    });

    it(`${token} is in token-map.json and a DESIGN 4.5 table row with ${value}`, () => {
      const entry = mapTokens[token];
      expect(entry, `${token} is missing from docs/design/token-map.json`).toBeTruthy();
      const values = [entry!.value, entry!.light, entry!.dark].filter((v): v is string => typeof v === "string");
      expect(values.length).toBeGreaterThan(0);
      for (const v of values) expect(norm(v)).toBe(norm(value));
      const row = design.split("\n").find((l) => new RegExp(`^\\|\\s*\`${token}\`\\s*\\|`).test(l));
      expect(row, `no DESIGN.md table row starts with \`${token}\``).toBeTruthy();
      expect(norm(row!)).toContain(norm(value));
    });
  }
});

describe("no hard-coded motion durations in app code (DESIGN 7 rule 1)", () => {
  // Guard: durations come from the tokens; the only literal outside tokens.css is the Reduce Motion cut to 1 ms.
  it("no source file outside tokens.css writes a millisecond literal, except the Reduce Motion 1ms rule", () => {
    const src = path.join(root, "apps/web/src");
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = path.join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(tsx?|css)$/.test(name) && !/\.test\.tsx?$/.test(name) && name !== "tokens.css") files.push(p);
      }
    };
    walk(src);
    const hits: string[] = [];
    for (const file of files) {
      readFileSync(file, "utf8")
        .split("\n")
        .forEach((line, i) => {
          if (/\b\d+(\.\d+)?ms\b/.test(line) && !/(animation|transition)-duration:\s*1ms\s*!important/.test(line)) {
            hits.push(`${path.relative(root, file)}:${i + 1}: ${line.trim()}`);
          }
        });
    }
    expect(hits).toEqual([]);
  });
});
