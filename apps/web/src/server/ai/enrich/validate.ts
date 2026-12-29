import "server-only";

import { BANNED_TERMS } from "../../../engine/templates/wording";
import { key } from "../../search/text";
import { bcp47, scriptMatches } from "./script";

/**
 * Hard checks on generated enrichment (issue #98; docs/features/08-ai.md AC-08-22). Output that fails is dropped,
 * never trimmed or repaired: the card keeps its catalog text.
 *
 *   native name   kept only if its script matches its BCP 47 tag (./script.ts, the pipeline's rule) and it is not
 *                 the English name again (compared with the search `key`: case, spaces, punctuation and accents
 *                 ignored, as the pipeline's native_draft does).
 *   description   the banned-term list of reasons and fixed templates (engine/templates/wording.ts, AC-08-12), one
 *                 line of 1-2 sentences and at most MAX_DESCRIPTION_WORDS words, neutral: it describes the dish and
 *                 does not speak to the reader or as the app.
 */

export const MAX_DESCRIPTION_WORDS = 30;
export const MAX_DESCRIPTION_SENTENCES = 2;

export type NativeNameCheck =
  | { readonly ok: true; readonly name: string; readonly lang: string }
  | { readonly ok: false; readonly why: "missing" | "script_mismatch" | "same_as_english" };

export function checkNativeName(
  generated: { readonly name: string | null; readonly lang: string | null },
  englishName: string,
): NativeNameCheck {
  const name = (generated.name ?? "").trim().replace(/\s+/g, " ");
  if (!name || !generated.lang?.trim()) return { ok: false, why: "missing" };
  const lang = bcp47(generated.lang);
  if (!lang || !scriptMatches(name, lang)) return { ok: false, why: "script_mismatch" };
  if (key(name) === key(englishName)) return { ok: false, why: "same_as_english" };
  return { ok: true, name, lang };
}

export type DescriptionVerdict = "ok" | "banned_term" | "invalid";

/** Speaking to the reader or as the app is not neutral. */
const NOT_NEUTRAL = /\b(you|you're|your|yours|we|we're|our|ours)\b/i;

const sentencesOf = (text: string) =>
  text
    .split(/[.!?]+(?=\s|$)/)
    .map((s) => s.trim())
    .filter((s) => /[\p{L}\p{N}]/u.test(s));

const wordCount = (text: string) => text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;

/** The description rule that failed, in the order the checks run (AC-08-29 `description.<rule>` codes). */
export type DescriptionRule = "multi_line" | "empty" | "banned_term" | "sentences" | "too_long" | "not_neutral";

/** The verdict and the first rule that failed (null when the verdict is ok). */
export function descriptionCheck(raw: string): { verdict: DescriptionVerdict; rule: DescriptionRule | null } {
  const fail = (rule: DescriptionRule) => ({ verdict: rule === "banned_term" ? ("banned_term" as const) : ("invalid" as const), rule });
  if (/[\r\n]/.test(raw.trim())) return fail("multi_line");
  const text = raw.trim().replace(/\s+/g, " ");
  if (!text) return fail("empty");
  if (BANNED_TERMS.some((term) => term.test(text.toLowerCase()))) return fail("banned_term");
  const sentences = sentencesOf(text);
  if (sentences.length < 1 || sentences.length > MAX_DESCRIPTION_SENTENCES) return fail("sentences");
  if (wordCount(text) > MAX_DESCRIPTION_WORDS) return fail("too_long");
  if (NOT_NEUTRAL.test(text)) return fail("not_neutral");
  return { verdict: "ok", rule: null };
}

export function validateDescription(raw: string): DescriptionVerdict {
  return descriptionCheck(raw).verdict;
}
