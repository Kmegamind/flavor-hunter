import "server-only";

import { BANNED_TERMS } from "../../../engine/templates/wording";
import { STILL_LEARNING } from "../../../engine/templates/why-this";

/**
 * Hard checks on a generated "Why this" reason (docs/features/08-ai.md AC-08-11 to AC-08-13; 02-today.md AC-02-19).
 * A reason that fails any check is discarded and the card keeps its template reason; nothing is trimmed or repaired.
 *
 * What is checked in code: banned terms (the shared list in engine/templates/wording.ts, also used by every fixed
 * template), 2-3 sentences, at most 45 words, a lead with the food (not with "you", "we" or "picked"), a mention of
 * the one history item supplied for the dish, and, when the data supports no link, the still-learning line and no
 * claimed link. "Uses only facts supplied" is asked of the model in the prompt; the link check is the part of it
 * that code can verify.
 */

export const BANNED_REASON_TERMS = BANNED_TERMS;
export const MIN_REASON_SENTENCES = 2;
export const MAX_REASON_SENTENCES = 3;
export const MAX_REASON_WORDS = 45;

export type ReasonVerdict = "ok" | "banned_term" | "invalid";

export interface ReasonCheck {
  /**
   * The history item the reason must mention (a dish name, a home place, a flavor), or several accepted spellings
   * of it; null when the data supports no link (AC-08-13).
   */
  readonly link: string | readonly string[] | null;
}

/** Leads that put the user or the picking before the food (AC-08-11: lead with texture, technique, ingredient). */
const NOT_FOOD_FIRST = /^(you|you're|your|we|we're|our|picked|because|this (is|was) picked|this pick)\b/i;
/** Phrases that claim a link to the user's history; refused when no link is supplied (AC-08-13). */
const CLAIMED_LINK =
  /\byou(?:'ve)? (?:love|loved|like|liked|enjoy|enjoyed|adore|crave|picked|chose)\b|\byour (?:favou?rites?|home|usual)\b|\bfavou?rites?\b/i;

const sentencesOf = (text: string) =>
  text
    .split(/[.!?]+(?=\s|$)/)
    .map((s) => s.trim())
    .filter((s) => /[\p{L}\p{N}]/u.test(s));

const wordCount = (text: string) => text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;

export function validateReason(raw: string, check: ReasonCheck): ReasonVerdict {
  const text = raw.trim().replace(/\s+/g, " ");
  if (!text) return "invalid";
  const lower = text.toLowerCase();
  if (BANNED_REASON_TERMS.some((term) => term.test(lower))) return "banned_term";

  const sentences = sentencesOf(text);
  if (sentences.length < MIN_REASON_SENTENCES || sentences.length > MAX_REASON_SENTENCES) return "invalid";
  if (wordCount(text) > MAX_REASON_WORDS) return "invalid";
  if (NOT_FOOD_FIRST.test(sentences[0])) return "invalid";

  const links = check.link === null ? [] : (typeof check.link === "string" ? [check.link] : check.link);
  const wanted = links.map((l) => l.trim().toLowerCase()).filter(Boolean);
  if (wanted.length > 0) {
    if (!wanted.some((l) => lower.includes(l))) return "invalid";
  } else {
    if (!lower.includes(STILL_LEARNING.toLowerCase().replace(/\.$/, ""))) return "invalid";
    if (CLAIMED_LINK.test(text)) return "invalid";
  }
  return "ok";
}
