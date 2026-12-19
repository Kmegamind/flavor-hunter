import "server-only";

import { isLoosening, type MyRulesSettings } from "../../features/my-rules/summary";
import { type EventStore, logEvent } from "../events/log-event";
import { parseStepInput, type OnboardingStore } from "../onboarding/flow";
import { OnboardingInputError, heatFromRow, normalizeSkipTerm } from "../repos/onboarding";

/**
 * My rules on the server (issue #89, feature 05 AC-05-14 to AC-05-16). The screen sends the whole setting after
 * each change; this checks it, writes only the parts that changed (through the same repository onboarding steps 3
 * and 4 use, so `user_heat.heat_changed_at` is stamped by the database when the level moves), and logs
 * `rules_changed`. A rule added here is enforced by the re-check of stored picks and batches on their next read
 * (issue #75, src/server/eligibility/recheck.ts); removals and raised heat apply at the next refresh or new batch.
 */

/** The rule tables, as the signed-in user sees them (row level security limits every call to their own rows). */
export type MyRulesStore = Pick<
  OnboardingStore,
  "getRules" | "saveRules" | "getSkipTerms" | "saveSkipTerms" | "getHeat" | "saveHeat"
>;

export type MyRulesErrorCode = "invalid_input" | "save_failed";

export type SaveMyRulesResult =
  | { ok: true; settings: MyRulesSettings; loosened: boolean }
  | { ok: false; errorCode: MyRulesErrorCode };

/**
 * The user's current rules. No heat row reads as the strictest heat and numbing, as the eligibility function reads
 * it (fails closed), so the screen never shows a looser limit than the one enforced.
 */
export async function loadMyRules(store: MyRulesStore, userId: string): Promise<MyRulesSettings> {
  const [rules, skipTerms, heat] = await Promise.all([
    store.getRules(userId),
    store.getSkipTerms(userId),
    store.getHeat(userId),
  ]);
  const { heat: level, numbing } = heat ?? heatFromRow(null);
  return { rules, skipTerms, heat: level, numbing };
}

/** Checks the browser's input with the onboarding step 3 and 4 parsers. Throws OnboardingInputError. */
export function parseMyRules(raw: unknown): MyRulesSettings {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new OnboardingInputError("my rules input must be an object");
  }
  const input = raw as Record<string, unknown>;
  const rules = parseStepInput({ step: 3, rules: input.rules, skipTerms: input.skipTerms });
  const heat = parseStepInput({ step: 4, heat: input.heat, numbing: input.numbing });
  if (rules.step !== 3 || heat.step !== 4) throw new OnboardingInputError("unexpected step");
  return {
    rules: rules.rules,
    skipTerms: [...new Set(rules.skipTerms.map(normalizeSkipTerm))],
    heat: heat.heat,
    numbing: heat.numbing,
  };
}

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((x) => b.includes(x));

/** `rules_changed` props: counts and levels only, never which rules or which ingredients (feature 07 analytics). */
function changeProps(before: MyRulesSettings, after: MyRulesSettings) {
  return {
    added: after.rules.filter((r) => !before.rules.includes(r)).length,
    removed: before.rules.filter((r) => !after.rules.includes(r)).length,
    heat_from: before.heat,
    heat_to: after.heat,
    numbing_from: before.numbing,
    numbing_to: after.numbing,
    skips_changed:
      after.skipTerms.filter((t) => !before.skipTerms.includes(t)).length +
      before.skipTerms.filter((t) => !after.skipTerms.includes(t)).length,
  };
}

/**
 * Saves one My rules change (AC-05-14). `loosened` says the toast must add "Your picks update on the next refresh."
 * (AC-05-16). Nothing is written or logged when nothing changed. A lost event never fails the save.
 */
export async function saveMyRules(
  store: MyRulesStore,
  events: EventStore,
  userId: string,
  raw: unknown,
): Promise<SaveMyRulesResult> {
  let next: MyRulesSettings;
  try {
    next = parseMyRules(raw);
  } catch (err) {
    if (err instanceof OnboardingInputError) return { ok: false, errorCode: "invalid_input" };
    throw err;
  }

  try {
    const before = await loadMyRules(store, userId);
    const rulesChanged = !sameList(before.rules, next.rules);
    const skipsChanged = !sameList(before.skipTerms, next.skipTerms);
    const heatChanged = before.heat !== next.heat || before.numbing !== next.numbing;
    if (!rulesChanged && !skipsChanged && !heatChanged) return { ok: true, settings: next, loosened: false };

    if (rulesChanged) await store.saveRules(userId, next.rules);
    if (skipsChanged) await store.saveSkipTerms(userId, next.skipTerms);
    if (heatChanged) await store.saveHeat(userId, { heat: next.heat, numbing: next.numbing });

    try {
      await logEvent(events, { userId, eventName: "rules_changed", props: changeProps(before, next) });
    } catch (err) {
      console.error("rules_changed was not recorded:", err instanceof Error ? err.message : err);
    }
    return { ok: true, settings: next, loosened: isLoosening(before, next) };
  } catch (err) {
    if (err instanceof OnboardingInputError) return { ok: false, errorCode: "invalid_input" };
    console.error("my rules were not saved:", err instanceof Error ? err.message : err);
    return { ok: false, errorCode: "save_failed" };
  }
}
