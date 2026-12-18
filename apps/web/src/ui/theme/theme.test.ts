import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Issue #34: every token in the design artefacts (docs/design/token-map.json, the machine copy of DESIGN.md section 4)
 * is a CSS variable exposed through Tailwind's `@theme`, with its light value there and its dark value in the
 * `prefers-color-scheme: dark` block. docs/design/check_tokens.mjs (src/design/tokens.test.ts) checks the values;
 * this test checks where they live, so Tailwind emits every one of them and dark mode overrides the same names.
 */
const repo = path.resolve(__dirname, "../../../../..");
const tokensCss = readFileSync(path.join(repo, "apps/web/src/app/tokens.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const globalsCss = readFileSync(path.join(repo, "apps/web/src/app/globals.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
type Entry = { value?: string; light?: string; dark?: string };
const tokens: Record<string, Entry> = JSON.parse(
  readFileSync(path.join(repo, "docs/design/token-map.json"), "utf8"),
).tokens;

/** The body of the first `{ ... }` block that starts at `start` (brace-matched). */
function block(text: string, start: number): string {
  let i = text.indexOf("{", start) + 1;
  const from = i;
  for (let depth = 1; depth > 0 && i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}") depth--;
  }
  return text.slice(from, i - 1);
}

function declarations(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of text.matchAll(/(--[A-Za-z0-9_-]+)\s*:\s*([^;{}]+);/g)) out.set(m[1], m[2].replace(/\s+/g, " ").trim());
  return out;
}

const norm = (v: string) => v.toLowerCase().replace(/\s+/g, "");
const themeStart = tokensCss.search(/@theme\s+static\s*\{/);
const darkStart = tokensCss.search(/@media\s*\(prefers-color-scheme:\s*dark\)\s*\{/);
const theme = declarations(themeStart >= 0 ? block(tokensCss, themeStart) : "");
const dark = declarations(darkStart >= 0 ? block(tokensCss, darkStart) : "");
const names = Object.keys(tokens);

describe("theme tokens (Tailwind v4 @theme, light and dark)", () => {
  it("declares the tokens in one `@theme static` block, so Tailwind emits every variable even when unused", () => {
    expect(themeStart).toBeGreaterThanOrEqual(0);
    expect(tokensCss.match(/@theme\b/g)).toHaveLength(1);
    expect(names.length).toBeGreaterThan(80);
  });

  it.each(names)("%s has an @theme entry with its light value", (name) => {
    const entry = tokens[name];
    expect(theme.has(name), `${name} is not in @theme`).toBe(true);
    expect(norm(theme.get(name)!)).toBe(norm(entry.value ?? entry.light!));
  });

  it.each(names)("%s has its dark value (an override in the dark block, or the light value when they are equal)", (name) => {
    const entry = tokens[name];
    const want = entry.value ?? entry.dark ?? entry.light!;
    const light = entry.value ?? entry.light!;
    const got = dark.get(name) ?? theme.get(name);
    expect(got, `${name} has no value`).toBeDefined();
    expect(norm(got!)).toBe(norm(want));
    if (norm(want) !== norm(light)) expect(dark.has(name), `${name} needs a dark override`).toBe(true);
  });

  it("overrides only known tokens in dark mode", () => {
    for (const name of dark.keys()) expect(names, `${name} in the dark block is not a token`).toContain(name);
  });

  it("the dark block re-declares variables on :root and follows prefers-color-scheme", () => {
    expect(darkStart).toBeGreaterThanOrEqual(0);
    expect(block(tokensCss, darkStart)).toMatch(/^\s*:root\s*\{/);
  });

  it("globals.css loads Tailwind and the tokens, has no colour literals and uses only token variables", () => {
    expect(globalsCss).toMatch(/@import\s+"tailwindcss"/);
    expect(globalsCss).toMatch(/@import\s+"\.\/tokens\.css"/);
    expect(globalsCss).not.toMatch(/#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/i);
    for (const m of globalsCss.matchAll(/var\((--[A-Za-z0-9_-]+)/g)) expect(names).toContain(m[1]);
  });
});
