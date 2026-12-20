import "server-only";

/**
 * Start over on the server (issue 105; feature 09 AC-09-12, feature 06 AC-06-16). The reset itself is one database
 * call, public.start_over(), run as the signed-in user: it deletes every `reset=delete` row (answers, rules, skips,
 * heat, signals, swipe batches, snapshots, ledger, meal logs and so the Passport stamps, feedback, cached AI reasons
 * and recipes), keeps the account and display name and sends onboarding back to step 1. Then
 * `start_over_confirmed` is logged (app_events is history that Start over keeps).
 */
export interface StartOverDeps {
  /** Runs public.start_over() for the signed-in user; resolves to the days since sign-up. */
  reset(): Promise<number>;
  logEvent(userId: string, eventName: string, props: Record<string, unknown>): Promise<void>;
}

export type StartOverResult = { ok: true } | { ok: false; errorCode: "start_over_failed" };

export async function startOver(deps: StartOverDeps, userId: string): Promise<StartOverResult> {
  let days: number;
  try {
    days = await deps.reset();
  } catch (err) {
    console.error("start over failed:", err instanceof Error ? err.message : err);
    return { ok: false, errorCode: "start_over_failed" };
  }
  try {
    await deps.logEvent(userId, "start_over_confirmed", { days_since_signup: days });
  } catch (err) {
    console.error("start_over_confirmed was not recorded:", err instanceof Error ? err.message : err);
  }
  return { ok: true };
}
