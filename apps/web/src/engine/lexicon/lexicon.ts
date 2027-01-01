// TypeScript reader of the shared ingredient lexicon (`data/seed/ingredient_lexicon.json`).
// The file is imported directly, never copied, so the app and the pipeline always use the same version.
// Matching follows the file's `matching` field and mirrors `pipeline/src/flavor_pipeline/lexicon.py`
// (norm, whole-word terms with plurals, exceptions, skip groups, numbing terms). Pure: no I/O.
import rawLexicon from "../../../../../data/seed/ingredient_lexicon.json";

import { charClass, isNormGap } from "./unicode-classes.generated";

export interface LexiconRule {
  readonly label: string;
  readonly status_column: string;
  readonly terms: readonly string[];
  readonly hidden_forms: readonly string[];
  readonly may_contain: readonly string[];
  readonly exceptions: readonly string[];
}

export interface IngredientLexicon {
  readonly version: string;
  readonly source: string;
  readonly rules: Readonly<Record<string, LexiconRule>>;
  /** Canonical skip term -> its synonyms (e.g. cilantro -> coriander leaf). */
  readonly skip_synonyms: Readonly<Record<string, readonly string[]>>;
  /** Ingredients that cause a numbing, tingling sensation (Sichuan pepper, timur, sansho…). */
  readonly numbing_terms: readonly string[];
}

/** Throws at import time if the file lacks what the eligibility limits rely on (fail closed). */
function checked(data: unknown): IngredientLexicon {
  const lex = data as Partial<IngredientLexicon> | null;
  const isTermList = (x: unknown) => Array.isArray(x) && x.every((t) => typeof t === "string" && t !== "");
  const problems: string[] = [];
  if (!lex || typeof lex !== "object") throw new Error("ingredient lexicon: not a JSON object");
  if (typeof lex.version !== "string" || !/^\d+\.\d+\.\d+$/.test(lex.version)) problems.push("version");
  if (!isTermList(lex.numbing_terms) || lex.numbing_terms!.length === 0) problems.push("numbing_terms");
  if (!lex.skip_synonyms || typeof lex.skip_synonyms !== "object") problems.push("skip_synonyms");
  else if (!Object.values(lex.skip_synonyms).every(isTermList)) problems.push("skip_synonyms values");
  if (!lex.rules || typeof lex.rules !== "object") problems.push("rules");
  if (problems.length > 0) throw new Error(`ingredient lexicon: invalid or missing ${problems.join(", ")}`);
  return lex as IngredientLexicon;
}

export const LEXICON: IngredientLexicon = checked(rawLexicon);

const SPECIAL: Readonly<Record<string, string>> = {
  ß: "ss", đ: "d", Đ: "d", ı: "i", ø: "o", Ø: "o", æ: "ae", Æ: "ae", ł: "l", Ł: "l", œ: "oe", þ: "th", "’": "'", "‘": "'",
};
const SPECIAL_RE = new RegExp(`[${Object.keys(SPECIAL).join("")}]`, "g");

/**
 * Same as `flavor_pipeline.normalize.norm`: NFKD, no accents, special letters, lower case, words split by one space.
 * The special letters come after NFKD (AC-11-113, issue 424), so a composed letter reads like its decomposed spelling.
 */
export function norm(s: string | null | undefined): string {
  if (!s) return "";
  return s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(SPECIAL_RE, (c) => SPECIAL[c])
    .toLowerCase()
    .replaceAll("&", " and ")
    .replaceAll("'", "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const patternCache = new Map<string, RegExp>();

/** Whole-word pattern for one term: optional plural `s`/`es`; consonant + `y` also matches `ies`. */
function pattern(term: string): RegExp {
  let re = patternCache.get(term);
  if (re === undefined) {
    const t = norm(term);
    const escape = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const stem = /[^aeiou]y$/.test(t) ? `${escape(t.slice(0, -1))}(?:y|ies)` : `${escape(t)}(?:s|es)?`;
    re = new RegExp(`(?<![\\p{L}\\p{N}_])${stem}(?![\\p{L}\\p{N}_])`, "gu");
    patternCache.set(term, re);
  }
  return re;
}

function spans(text: string, terms: Iterable<string>): [string, number, number][] {
  const out: [string, number, number][] = [];
  for (const term of terms) {
    if (norm(term) === "") continue;
    for (const m of text.matchAll(pattern(term))) out.push([term, m.index, m.index + m[0].length]);
  }
  return out;
}

// AC-11-103 List items 2: the separator words (whole words after `norm`; `&` becomes `and` there).
const SEPARATOR_WORDS: ReadonlySet<string> = new Set(["and", "or", "with", "plus"]);

const words = (s: string): string[] => s.split(" ").filter((w) => w !== "");

/**
 * AC-11-103 and AC-11-105 (issue 412) [safety]: `norm(text)` and the [start, end) ranges of its list items in it, equal
 * to Python's `flavor_pipeline.lexicon.list_items`. The split reads the ORIGINAL text's code points through the
 * table generated from `flavor_pipeline.unicode_classes` (never JavaScript's Unicode property classes): it ends an
 * item at every separator character and around every separator word. Fail closed, every word its own item, when the
 * text holds a `norm_gap` character or when the words of the pieces are not the words of `norm(text)`.
 */
export function listItems(text: string | null | undefined): { readonly norm: string; readonly items: [number, number][] } {
  const n = norm(text);
  const src = text ?? "";
  let ws: string[] = [];
  let ids: number[] = [];
  let failClosed = false;
  const pieces: string[] = [];
  let cur = "";
  for (const c of src) {
    const cp = c.codePointAt(0)!;
    if (isNormGap(cp)) {
      failClosed = true;
      break;
    }
    if (charClass(cp) === "separator") {
      pieces.push(cur);
      cur = "";
    } else {
      cur += c;
    }
  }
  pieces.push(cur);
  if (!failClosed) {
    let item = 0;
    for (const piece of pieces) {
      item += 1;
      for (const w of words(norm(piece))) {
        ws.push(w);
        if (SEPARATOR_WORDS.has(w)) {
          ids.push(item + 1);
          item += 2;
        } else {
          ids.push(item);
        }
      }
    }
    failClosed = ws.join(" ") !== n;
  }
  if (failClosed) {
    ws = words(n);
    ids = ws.map((_, i) => i);
  }
  const ranges = new Map<number, [number, number]>();
  let pos = 0;
  ws.forEach((w, i) => {
    const start = ranges.get(ids[i])?.[0] ?? pos;
    ranges.set(ids[i], [start, pos + w.length]);
    pos += w.length + 1;
  });
  return { norm: n, items: [...ranges.values()] };
}

/**
 * Distinct terms occurring in `text` (normalised here) outside every occurrence of an exception that lies within one
 * list item (matching rule 3 with AC-11-105 [safety]: an exception occurrence that spans a separator shields nothing),
 * sorted.
 */
export function findTerms(text: string, terms: Iterable<string>, exceptions: Iterable<string> = []): string[] {
  const excs = [...exceptions];
  let t: string;
  let shields: [string, number, number][] = [];
  if (excs.length > 0) {
    const { norm: n, items } = listItems(text);
    t = n;
    shields = spans(t, excs).filter(([, a, b]) => items.some(([x, y]) => x <= a && b <= y));
  } else {
    t = norm(text);
  }
  const found = new Set<string>();
  for (const [term, s, e] of spans(t, terms)) {
    if (!shields.some(([, a, b]) => a <= s && e <= b)) found.add(term);
  }
  return [...found].sort();
}

/** Every term a user's skip stands for: its synonym group (canonical term first), or just the term itself. */
export function skipGroup(skipTerm: string): string[] {
  const s = norm(skipTerm);
  if (s === "") return [];
  for (const [canonical, synonyms] of Object.entries(LEXICON.skip_synonyms)) {
    if (canonical === s || synonyms.includes(s)) return [canonical, ...synonyms];
  }
  return [s];
}

export function matchesSkip(ingredient: string, skipTerm: string): boolean {
  return findTerms(ingredient, skipGroup(skipTerm)).length > 0;
}

export function isNumbing(ingredient: string): boolean {
  return findTerms(ingredient, LEXICON.numbing_terms).length > 0;
}
