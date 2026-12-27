import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Issue #231 part 1 and the Hibiscus accent: the Ube/accent colour rules of DESIGN 4.2 (roles) and 4.2.1 C1-C3 and
// rule 6 (decisions.md 2026-12-21 rows, fixes approved by the owner 2026-12-24; accent and C1-C4 owner 2026-12-26).
// AC-02-14, AC-05-01, AC-05-26, AC-06-07.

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
 * Full-strength Ube used as a fill or stroke (C1: controls only, plus the identity card block). `text-tint` (links,
 * plain buttons) and `bg-tint-soft` (the soft wash, which stays) are not matched; `*-tint-block` (the deep Ube block)
 * is. Variant prefixes (`aria-pressed:`) are stripped.
 */
const UBE = /^(bg|border|ring|fill|stroke|outline|from|via|to|shadow|decoration)-tint(-block)?$/;
/** Any accent colour class (C2: the accent is for the listed roles); `*-on-accent` is text on the accent and is fine. */
const ACCENT = /^[a-z]+-accent$/;
function colourUses(file: string): string[] {
  // Comments describe tokens; only code counts.
  const text = readFileSync(path.join(SRC, file), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
  const found = new Set<string>();
  for (const raw of text.split(/[\s"'`{}()$,;]+/)) {
    const base = raw.split(":").pop() ?? "";
    if (UBE.test(base) || ACCENT.test(base)) found.add(base);
    if (raw === "--color-tint" || raw === "--color-tint-block" || raw === "--color-accent") found.add(raw);
    // The retired Mango names (the accent replaced Mango, owner 2026-12-26): never listed, so any use fails.
    if (/^[a-z-]*-mango$|^--color-(on-)?mango$/i.test(base)) found.add(base);
  }
  return [...found];
}

/**
 * Uses that follow the rules, with the rule that allows each. A use not listed here fails the guard: either it breaks
 * 4.2 / 4.2.1, or the list needs a new entry with its rule (reviewed in the PR).
 */
const ALLOWED: Record<string, string> = {
  // Ube: buttons and controls (4.2.1 C1).
  "ui/button.tsx|bg-tint": "Prominent button fill",
  "app/(auth)/welcome/page.tsx|bg-tint": "Prominent button (Welcome)",
  "app/(auth)/welcome/email/email-sign-in-form.tsx|bg-tint": "Prominent button (email sign-in)",
  "features/recipe/recipe-screen.tsx|bg-tint": "checked tick circle of a toggle row (checkmark, control)",
  "features/recipe/adjust/change-panel.tsx|bg-tint": "removable chip, a button",
  "features/rules/skip-terms-field.tsx|bg-tint": "removable skip chip, a button (toggle chip on, 5.6)",
  "features/feedback/answers/feedback-answers.tsx|bg-tint": "toggle chip on (aria-pressed, 5.6)",
  "features/study/annotation/band-rank-flow.tsx|outline-tint": "focus ring of a radio control (4.2 tint role)",
  "features/my-taste/identity-card.tsx|bg-tint-block":
    "identity card fill, deep Ube in both themes: the whole card is the Share button (C1)",
  // Accent roles (4.2, 4.2.1 C2).
  "features/dish-card/dish-card.tsx|bg-accent": "Taste of home tag",
  "ui/segmented-control.tsx|bg-accent": "Taste of home segment dot",
  "app/(tabs)/tab-bar.tsx|bg-accent": "tab badge",
  "features/passport/stamps.tsx|border-accent": "stamp ring and outline-stamp ring",
  "features/passport/stamps.tsx|text-accent": "stamp-in ring drawn in currentColor (stamp ring, 4.2)",
  "features/eat-this/today-eat-this.tsx|border-accent": "Stamped line stamp mark: 16 px accent ring (DESIGN 5.7 item 8)",
  "features/swipe/refreshed/picks-refreshed-sheet.tsx|bg-accent":
    "Picks Refreshed hero band (4.2.1 rule 2, C2 b); icon and title on it in --color-on-accent (#231 part 2)",
  "features/onboarding/reveal/reveal.tsx|bg-accent":
    "Reveal hero band (4.2.1 rule 2, DESIGN 6.2 Reveal, AC-01-21); title on it in --color-on-accent (#250)",
  // Ube in the batch recap (5.8a, #249).
  "features/swipe/recap/batch-recap.tsx|bg-tint": "toggle chip on: reason chips and + Want to eat (5.6, 5.8a, C1 toggles)",
  "features/swipe/recap/batch-recap.tsx|outline-tint":
    "2 px tint outline of the pile under a lifted row, the drop target of a drag (5.8a)",
};

/** Retired code that another issue deletes; not judged here. */
const RETIRED = [/^features\/bands\//]; // tolerance band, DESIGN 5.13, removed by #253

describe("Ube/accent colour guard (DESIGN 4.2, 4.2.1 C1-C3)", () => {
  it("uses full-strength Ube and any accent only where a rule allows it, and no Mango name at all", () => {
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

  // Every accent role, both themes (owner 2026-12-26): listed in token-map.json so check_tokens.mjs checks them.
  const ACCENT_PAIRS: [string, string, string[], number][] = [
    ["text on the accent (Taste of home tag, hero band)", "--color-on-accent", ["--color-accent"], 4.5],
    ["Taste of home segment dot on the control track", "--color-accent", ["--color-fill", "--color-bg"], 3],
    ["stamp and Stamped-line ring on the surface", "--color-accent", ["--color-surface"], 3],
    ["tab badge on the tab bar", "--color-accent", ["--color-bar", "--color-bg"], 3],
    ["identity card text on the block", "--color-on-tint-block", ["--color-tint-block"], 4.5],
    ["level capsule and tag text on the 16 % mix", "--color-on-tint-block", ["--color-on-tint-block-soft", "--color-tint-block"], 4.5],
    ["progress fill on the 24 % track", "--color-on-tint-block", ["--color-on-tint-block-track", "--color-tint-block"], 3],
  ];
  for (const [role, text, on, min] of ACCENT_PAIRS) {
    it(`lists the ${role}: ${text} on ${on.join(" over ")}, ${min}:1`, () => {
      expect(listed(text, on, min)).toBe(true);
    });
    for (const theme of ["light", "dark"] as const) {
      it(`${role} passes ${min}:1 (${theme})`, () => {
        const layers = on.map((t) => value(t, theme));
        let bg = layers[layers.length - 1];
        for (let i = layers.length - 2; i >= 0; i--) bg = over(layers[i], bg);
        expect(ratio(over(value(text, theme), bg), bg)).toBeGreaterThanOrEqual(min);
      });
    }
  }

  // The identity card is deep Ube in both themes (C1, owner 2026-12-26): the block does not follow the theme's tint.
  it("keeps the identity card block the same deep Ube in light and dark", () => {
    expect(value("--color-tint-block", "dark")).toEqual(value("--color-tint-block", "light"));
    expect(value("--color-tint-block", "light")).toEqual(value("--color-tint", "light"));
  });
});
