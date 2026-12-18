import "server-only";

/**
 * Name rules shared with the pipeline matcher, ported from pipeline/src/flavor_pipeline/normalize.py (norm, key,
 * strip_parens, variants_of) and the fuzzy score in pipeline/src/flavor_pipeline/match/tiers.py (rapidfuzz ratio and
 * token_sort_ratio). text.test.ts holds values produced by the Python code, so the two cannot drift silently.
 * Pure functions, no I/O.
 */

const SPECIAL: Record<string, string> = {
  ß: "ss",
  đ: "d",
  Đ: "d",
  ı: "i",
  ø: "o",
  Ø: "o",
  æ: "ae",
  Æ: "ae",
  ł: "l",
  Ł: "l",
  œ: "oe",
  þ: "th",
  "’": "'",
  "‘": "'",
};
const SPECIAL_RE = new RegExp(`[${Object.keys(SPECIAL).join("")}]`, "g");

/**
 * Lower-case, strip diacritics and punctuation, '&' -> 'and', collapse spaces. Latin, Cyrillic, Greek and CJK text
 * normalise exactly as in Python; for scripts with spacing vowel signs (e.g. Devanagari) this drops every combining
 * mark, where Python splits the word at some of them: such names still match themselves, only the spacing differs
 * (the spacing-free key is the same). No script is stripped: CJK, Thai, Devanagari, Hangul and kana letters stay.
 */
export function norm(s: string | null | undefined): string {
  if (!s) return "";
  let t = s.replace(SPECIAL_RE, (c) => SPECIAL[c]);
  t = t.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
  t = t.replaceAll("&", " and ").replaceAll("'", "");
  t = t.replace(/[^\p{L}\p{N}_]+/gu, " ").replaceAll("_", " ");
  return t.replace(/\s+/g, " ").trim();
}

/** Spacing-insensitive key: 'hot pot' == 'hotpot'. */
export function key(s: string | null | undefined): string {
  return norm(s).replaceAll(" ", "");
}

/**
 * Type-ahead test on normalised text (issue 173): does `q` start at the start of `s` or of one of its later words,
 * with spaces ignored on both sides from that point on? 'hotpot' finds 'chongqing hot pot', 'hot pot' finds
 * 'lancashire hotpot'; 'otpot' (the middle of a word) finds nothing. Scripts written without spaces (Chinese,
 * Japanese, Thai) have one word, so they match by prefix.
 */
export function startsAtWord(s: string, q: string): boolean {
  const qKey = q.replaceAll(" ", "");
  if (qKey === "") return false;
  for (let i = 0; i < s.length; i++) {
    if ((i === 0 || s[i - 1] === " ") && s[i] !== " " && s.slice(i).replaceAll(" ", "").startsWith(qKey)) return true;
  }
  return false;
}

/** Normalised text written in Latin script only (letters, digits, spaces); the only text typo tolerance applies to. */
export function isLatin(s: string): boolean {
  return /^[\p{Script=Latin}\p{N} ]+$/u.test(s) && /\p{L}/u.test(s);
}

/** Remove bracketed parts: 'Manti (Central Asian)' -> 'Manti'. */
export function stripParens(s: string): string {
  return s.replace(/\([^)]*\)/g, " ").trim();
}

/** A name as given, without brackets, and each '/'-separated part; keys shorter than 3 characters are dropped. */
export function variantsOf(name: string): Set<string> {
  const bare = stripParens(name);
  const out = new Set([name, bare, ...bare.split(/\s*\/\s*/)]);
  return new Set([...out].filter((v) => key(v).length >= 3));
}

/** Length of the longest common subsequence (by UTF-16 code unit, as the catalog names are BMP text). */
function lcs(a: string, b: string): number {
  if (a.length === 0 || b.length === 0) return 0;
  let prev = new Array<number>(b.length + 1).fill(0);
  let cur = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[b.length];
}

/** rapidfuzz fuzz.ratio: normalised Indel similarity, 0-100. */
export function ratio(a: string, b: string): number {
  const total = a.length + b.length;
  if (total === 0) return 100;
  return (100 * 2 * lcs(a, b)) / total;
}

/** rapidfuzz fuzz.token_sort_ratio: ratio of the whitespace-split words, sorted and re-joined. */
export function tokenSortRatio(a: string, b: string): number {
  const sorted = (s: string) => s.split(/\s+/).filter(Boolean).sort().join(" ");
  return ratio(sorted(a), sorted(b));
}

/** The matcher's fuzzy score: max(ratio, token_sort_ratio, ratio without spaces). */
export function fuzzyScore(a: string, b: string): number {
  return Math.max(ratio(a, b), tokenSortRatio(a, b), ratio(a.replaceAll(" ", ""), b.replaceAll(" ", "")));
}
