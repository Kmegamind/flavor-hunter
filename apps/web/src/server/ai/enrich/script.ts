import "server-only";

/**
 * Writing systems of names and BCP 47 language tags (issue #98, AC-08-22): the app-side port of the pipeline's rule
 * in pipeline/src/flavor_pipeline/scripts.py (issue 175), so a native name generated at request time is held to the same
 * rule as one drafted in the pipeline. A name matches its tag when every letter belongs to one of the scripts the
 * language is written in and there is at least one letter. Digits, spaces, punctuation and combining marks carry no
 * script; letters shared by several scripts (the kana length mark) count for each of them.
 *
 * The language table must stay equal to the Python one: script.test.ts reads scripts.py and fails when a language
 * there is missing here.
 */

const HAN = "Han";
const KANA = "Kana";
const HANGUL = "Hangul";
const LATIN = "Latin";

/** Script -> the Unicode Script_Extensions values that count as it (kana is Hiragana or Katakana). */
const SCRIPT_PATTERNS: readonly (readonly [string, RegExp])[] = (
  [
    [HAN, ["Han"]],
    [KANA, ["Hiragana", "Katakana"]],
    [HANGUL, ["Hangul"]],
    [LATIN, ["Latin"]],
    ...[
      "Cyrillic", "Greek", "Arabic", "Hebrew", "Thai", "Lao", "Khmer", "Myanmar", "Sinhala", "Tamil", "Telugu",
      "Kannada", "Malayalam", "Devanagari", "Bengali", "Gujarati", "Gurmukhi", "Oriya", "Tibetan", "Georgian",
      "Armenian", "Ethiopic", "Thaana", "Javanese", "Balinese", "Sundanese", "Mongolian", "Cherokee",
      "Canadian_Aboriginal", "Syriac", "Tifinagh", "Bopomofo", "Yi",
    ].map((s) => [s, [s]] as const),
  ] as const
).map(([name, values]) => [name, new RegExp(`^[${values.map((v) => `\\p{scx=${v}}`).join("")}]$`, "u")] as const);

const LETTER = /^\p{L}$/u;
/** Letters with no script of their own (modifier letters such as the okina). */
const NO_SCRIPT = /^[\p{sc=Common}\p{sc=Inherited}]$/u;
/** A letter of a script the table does not know: never matches any language. */
const OTHER = "Other";

const CHINESE_LANGUAGES = ["zh", "yue", "wuu", "lzh", "gan", "hak", "hsn", "cdo", "cjy", "cpx", "czh", "mnp"];
const set = (...scripts: string[]) => scripts;
const each = (langs: readonly string[], scripts: string[]) => Object.fromEntries(langs.map((l) => [l, scripts]));

/** Language (primary subtag) -> scripts, for languages not written only in Latin. Same as scripts.py. */
export const LANGUAGE_SCRIPTS: Readonly<Record<string, readonly string[]>> = {
  ...each(CHINESE_LANGUAGES, set(HAN)),
  nan: set(HAN, LATIN),
  ja: set(HAN, KANA),
  ko: set(HANGUL, HAN),
  ...each(
    ["ru", "uk", "be", "bg", "mk", "kk", "ky", "tg", "tt", "ba", "cv", "ce", "os", "sah", "mn", "bua", "kv", "udm",
     "mhr", "av", "lez", "ab", "kbd", "ady", "inh", "rue", "xal", "tyv", "krc", "myv", "mdf"],
    set("Cyrillic"),
  ),
  ...each(["sr", "uz", "az", "tk", "sh", "bs", "cnr"], set("Cyrillic", LATIN)),
  ...each(
    ["ar", "fa", "ur", "ps", "ckb", "sd", "ug", "prs", "azb", "arz", "ary", "arq", "acm", "apc", "ajp", "aeb", "pnb",
     "skr", "bal", "lrc", "mzn", "glk", "ks"],
    set("Arabic"),
  ),
  ku: set(LATIN, "Arabic"),
  ms: set(LATIN, "Arabic"),
  he: set("Hebrew"),
  yi: set("Hebrew"),
  lad: set(LATIN, "Hebrew"),
  el: set("Greek"),
  grc: set("Greek"),
  ka: set("Georgian"),
  hy: set("Armenian"),
  hyw: set("Armenian"),
  am: set("Ethiopic"),
  ti: set("Ethiopic"),
  tig: set("Ethiopic"),
  th: set("Thai"),
  lo: set("Lao"),
  km: set("Khmer"),
  my: set("Myanmar"),
  shn: set("Myanmar"),
  si: set("Sinhala"),
  ta: set("Tamil"),
  te: set("Telugu"),
  kn: set("Kannada"),
  ml: set("Malayalam"),
  gu: set("Gujarati"),
  pa: set("Gurmukhi"),
  or: set("Oriya"),
  bn: set("Bengali"),
  as: set("Bengali"),
  mni: set("Bengali"),
  ...each(["hi", "mr", "ne", "sa", "mai", "bho", "new", "kok", "awa", "doi"], set("Devanagari")),
  dz: set("Tibetan"),
  bo: set("Tibetan"),
  dv: set("Thaana"),
  jv: set(LATIN, "Javanese"),
  ban: set(LATIN, "Balinese"),
  su: set(LATIN, "Sundanese"),
  iu: set("Canadian_Aboriginal", LATIN),
  chr: set("Cherokee"),
  syc: set("Syriac"),
  zgh: set("Tifinagh"),
  ii: set("Yi"),
};

/** BCP 47 script subtag -> scripts. Same as scripts.py SCRIPT_SUBTAG. */
const SCRIPT_SUBTAG: Readonly<Record<string, readonly string[]>> = {
  Hans: set(HAN),
  Hant: set(HAN),
  Hani: set(HAN),
  Jpan: set(HAN, KANA),
  Kore: set(HANGUL, HAN),
  Hang: set(HANGUL),
  Latn: set(LATIN),
  Cyrl: set("Cyrillic"),
  Arab: set("Arabic"),
  Grek: set("Greek"),
  Hebr: set("Hebrew"),
  Deva: set("Devanagari"),
  Beng: set("Bengali"),
  Thai: set("Thai"),
  Java: set("Javanese"),
};

const TAG = /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i;

/** The scripts of one letter (empty for a non-letter or a letter with no script of its own). */
function scriptsOfChar(ch: string): string[] {
  if (!LETTER.test(ch)) return [];
  const found = SCRIPT_PATTERNS.filter(([, re]) => re.test(ch)).map(([name]) => name);
  if (found.length > 0) return found;
  return NO_SCRIPT.test(ch) ? [] : [OTHER];
}

/** Every script the letters of `text` are written in. */
export function scriptsOf(text: string): Set<string> {
  const out = new Set<string>();
  for (const ch of text) for (const s of scriptsOfChar(ch)) out.add(s);
  return out;
}

/** A language code in BCP 47 form (language lower case, script title case, region upper case), or null. */
export function bcp47(code: string | null | undefined): string | null {
  const c = (code ?? "").trim();
  if (!c || !TAG.test(c)) return null;
  const [lang, ...rest] = c.split("-");
  const parts = rest.map((p) => {
    if (p.length === 4 && /^[a-z]+$/i.test(p)) return p.charAt(0).toUpperCase() + p.slice(1).toLowerCase();
    if (p.length === 2 && /^[a-z]+$/i.test(p)) return p.toUpperCase();
    return p.toLowerCase();
  });
  return [lang.toLowerCase(), ...parts].join("-");
}

/** Scripts a name with this BCP 47 tag may be written in. */
function expectedScripts(tag: string): readonly string[] {
  const [lang, ...rest] = tag.split("-");
  for (const p of rest) if (SCRIPT_SUBTAG[p]) return SCRIPT_SUBTAG[p];
  return Object.hasOwn(LANGUAGE_SCRIPTS, lang) ? LANGUAGE_SCRIPTS[lang] : [LATIN];
}

/** AC-08-22: every letter is in a script of the tag's language (each letter in at least one), and there is a letter. */
export function scriptMatches(text: string, tag: string | null | undefined): boolean {
  const t = bcp47(tag);
  if (!t) return false;
  const expected = new Set(expectedScripts(t));
  let letters = 0;
  for (const ch of text) {
    const scripts = scriptsOfChar(ch);
    if (scripts.length === 0) continue;
    letters++;
    if (!scripts.some((s) => expected.has(s))) return false;
  }
  return letters > 0;
}
