import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Issue #231 part 1: the Ube/Mango colour rules of DESIGN 4.2 (roles) and 4.2.1 rules 3, 4 and 6
// (decisions.md 2026-12-21 rows; fixes approved by the owner 2026-12-24). AC-02-14, AC-05-01, AC-05-26, AC-06-07.

const SRC = path.resolve(__dirname, "..");
const TOKEN_MAP = path.resolve(__dirname, "../../../../docs/design/token-map.json");

/** Every non-test .ts / .tsx file under apps/web/src, as a path relative to src. */
function sourceFiles(dir = SRC): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    if (!/\.(ts|tsx)$/.test(entry.name) || /\.test\.(ts|tsx)$/.test(entry.name)) return [];
    return [path.relative(SRC, full).split(path.sep).join("/")];
  });
}

/**
 * Full-strength Ube used as a fill or stroke (rule 3: primary buttons and controls only). `text-tint` (links, plain
 * buttons) and `bg-tint-soft` (the soft wash, which stays) are not matched. Variant prefixes (`aria-pressed:`) are
 * stripped.
 */
const UBE = /^(bg|border|ring|fill|stroke|outline|from|via|to|shadow|decoration)-tint$/;
/** Any Mango colour class (4.2: Mango is for fills in the listed roles); `*-on-mango` is text on Mango and is fine. */
const MANGO = /^[a-z]+-mango$/;

function colourUses(file: string): string[] {
  // Comments describe tokens; only code counts.
  const text = readFileSync(path.join(SRC, file), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
  const found = new Set<string>();
  for (const raw of text.split(/[\s"'`{}()$,;]+/)) {
    const base = raw.split(":").pop() ?? "";
    if (UBE.test(base) || MANGO.test(base)) found.add(base);
    if (raw === "--color-tint" || raw === "--color-mango") found.add(raw);
  }
  return [...found];
}

/**
 * Uses that follow the rules, with the rule that allows each. A use not listed here fails the guard: either it breaks
 * 4.2 / 4.2.1, or the list needs a new entry with its rule (reviewed in the PR).
 */
const ALLOWED: Record<string, string> = {
  // Ube: buttons and controls (4.2.1 rule 3).
  "ui/button.tsx|bg-tint": "Prominent button fill",
  "app/(auth)/welcome/page.tsx|bg-tint": "Prominent button (Welcome)",
  "app/(auth)/welcome/email/email-sign-in-form.tsx|bg-tint": "Prominent button (email sign-in)",
  "features/recipe/recipe-screen.tsx|bg-tint": "checked tick circle of a toggle row (checkmark, control)",
  "features/recipe/adjust/change-panel.tsx|bg-tint": "removable chip, a button",
  "features/rules/skip-terms-field.tsx|bg-tint": "removable skip chip, a button (toggle chip on, 5.6)",
  "features/feedback/answers/feedback-answers.tsx|bg-tint": "toggle chip on (aria-pressed, 5.6)",
  "features/study/annotation/band-rank-flow.tsx|outline-tint": "focus ring of a radio control (4.2 tint role)",
  "features/my-taste/identity-card.tsx|bg-tint":"identity card fill: the whole card is the Share button (rule 3)",
  // Ube: progress fills named in the 4.2 tint role.
  "features/onboarding/flow/onboarding-flow.tsx|bg-tint": "onboarding progress fill (4.2 tint role)",
  "features/study/rating/rating-flow.tsx|bg-tint": "study progress fill (same pattern as onboarding progress)",
  "features/study/annotation/band-rank-flow.tsx|bg-tint": "study progress fill (same pattern as onboarding progress)",
  // Open: DESIGN 5.8 still says done segments are --color-tint while 4.2.1 rule 3 says the Swipe progress moves off
  // it; no target token is specified. Owned by the Swipe progress work (#248); see .agent-handoff/231/tests.md.
  "features/swipe/progress/progress.tsx|bg-tint": "Swipe progress (open question, #248)",
  // Mango roles (4.2).
  "features/dish-card/dish-card.tsx|bg-mango": "Taste of home tag",
  "ui/segmented-control.tsx|bg-mango": "Taste of home segment dot",
  "app/(tabs)/tab-bar.tsx|bg-mango": "tab badge",
  "features/passport/stamps.tsx|border-mango": "stamp ring and outline-stamp ring",
  // Part 2 of #231 (hero band on Picks Refreshed, after #249/#250) moves this icon onto the band in --color-on-mango.
  "features/swipe/refreshed/picks-refreshed-sheet.tsx|text-mango": "Picks Refreshed icon (part 2 of #231)",
};

/** Retired code that another issue deletes; not judged here. */
const RETIRED = [/^features\/bands\//]; // tolerance band, DESIGN 5.13, removed by #253

describe("Ube/Mango colour guard (DESIGN 4.2, 4.2.1 rules 3 and 4)", () => {
  it("uses full-strength Ube and any Mango only where a rule allows it", () => {
    const offenders = sourceFiles()
      .filter((file) => !RETIRED.some((re) => re.test(file)))
      .flatMap((file) => colourUses(file).map((use) => `${file}|${use}`))
      .filter((key) => !(key in ALLOWED));
    expect(offenders).toEqual([]);
  });
});

// ---- contrast of the new pairings (4.2.1 rule 6) -------------------------------------------------------------

type Theme = "light" | "dark";
interface TokenMap {
  tokens: Record<string, { light: string; dark?: string }>;
  contrast: { text: string; on: string[]; min: number }[];
}
const map = JSON.parse(readFileSync(TOKEN_MAP, "utf8")) as TokenMap;

type Rgba = [number, number, number, number];
function rgba(v: string): Rgba {
  const s = v.replace(/\s+/g, "").toLowerCase();
  const hex = /^#([0-9a-f]{6})$/.exec(s);
  if (hex) return [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16)).concat(1) as Rgba;
  const m = /^rgba?\(([\d.]+),([\d.]+),([\d.]+)(?:,([\d.]+))?\)$/.exec(s);
  if (!m) throw new Error(`cannot parse ${v}`);
  return [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]];
}
const value = (token: string, theme: Theme) => {
  const t = map.tokens[token];
  const v = theme === "dark" && t.dark && t.dark !== "same" ? t.dark : t.light;
  return rgba(v);
};
const over = (fg: Rgba, bg: Rgba): Rgba => [0, 1, 2].map((i) => fg[i] * fg[3] + bg[i] * (1 - fg[3])).concat(1) as Rgba;
const withAlpha = (c: Rgba, a: number): Rgba => [c[0], c[1], c[2], a];
const luminance = (c: Rgba) => {
  const f = (x: number) => {
    x /= 255;
    return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
};
const ratio = (a: Rgba, b: Rgba) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
const listed = (text: string, on: string[], min: number) =>
  map.contrast.some((p) => p.text === text && p.min >= min && JSON.stringify(p.on) === JSON.stringify(on));

describe("contrast pairs for the new colour pairings (DESIGN 4.2.1 rule 6)", () => {
  it("lists the stamp badge text: --color-surface on --color-label, 4.5:1 (checked by check_tokens.mjs)", () => {
    expect(listed("--color-surface", ["--color-label"], 4.5)).toBe(true);
  });

  it("lists the flavour dots: --color-label on --color-surface-inset, 3:1 shape (checked by check_tokens.mjs)", () => {
    expect(listed("--color-label", ["--color-surface-inset"], 3)).toBe(true);
  });

  // token-map.json layers are token names only, so the on-tint mixes of the identity card cannot be listed there;
  // they are computed here from the same token values, both themes.
  for (const theme of ["light", "dark"] as const) {
    const tint = value("--color-tint", theme);
    const onTint = value("--color-on-tint", theme);
    const mix24 = over(withAlpha(onTint, 0.24), tint);

    it(`level capsule text --color-on-tint on an on-tint 24 % mix over --color-tint passes 4.5:1 (${theme})`, () => {
      expect(ratio(onTint, mix24)).toBeGreaterThanOrEqual(4.5);
    });

    it(`progress fill --color-on-tint on its on-tint 24 % track passes 3:1 (${theme})`, () => {
      expect(ratio(onTint, mix24)).toBeGreaterThanOrEqual(3);
    });
  }
});
