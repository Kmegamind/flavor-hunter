import "server-only";

/**
 * Delete account on the server (issue 106; feature 09 AC-09-14, AC-09-15, feature 06 AC-06-16). The deletion is one
 * database call, public.delete_account(user_id), run with the secret key: it records a deletion job and blocks the
 * account (banned in Supabase Auth, every session ended), then in one transaction deletes the user's rows in every
 * user table, counts the anonymous `account_deleted` event and deletes the Auth user. A failure part-way keeps the
 * job and the block; this module retries at once, alerts the owner through the server log, and leaves the job for
 * public.retry_account_deletions(), which every later deletion request also runs.
 */
export type DeletionOutcome = "deleted" | "failed" | "not_found";

export interface DeleteAccountDeps {
  /** Runs public.delete_account(userId) with the secret key. */
  runDeletion(userId: string): Promise<DeletionOutcome>;
  /** Retries every unfinished deletion (public.retry_account_deletions()). */
  retryPending(): Promise<void>;
  /** Clears this browser's auth cookies (the sessions are already ended on the server). */
  signOut(): Promise<void>;
  /** Pause between attempts (tests pass a no-op). */
  wait?(ms: number): Promise<void>;
}

/** deletion_pending: started, blocked, will be retried; delete_failed: nothing was started (no session, no key). */
export type DeleteAccountResult = { ok: true } | { ok: false; errorCode: "deletion_pending" | "delete_failed" };

/** Start of every owner alert line in the server log (search the Vercel logs for it). Never followed by a user id. */
export const DELETION_ALERT = "ALERT account deletion";
export const DELETION_ATTEMPTS = 3;
const RETRY_DELAY_MS = 500;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function deleteAccount(deps: DeleteAccountDeps, userId: string): Promise<DeleteAccountResult> {
  const wait = deps.wait ?? sleep;
  try {
    await deps.retryPending();
  } catch (err) {
    console.error(`${DELETION_ALERT}: retrying unfinished deletions failed:`, err instanceof Error ? err.message : err);
  }

  let done = false;
  for (let attempt = 1; attempt <= DELETION_ATTEMPTS && !done; attempt++) {
    if (attempt > 1) await wait(RETRY_DELAY_MS * (attempt - 1));
    try {
      done = (await deps.runDeletion(userId)) !== "failed";
      if (!done) console.error(`${DELETION_ALERT} failed (attempt ${attempt}); the job is kept in public.deletion_jobs`);
    } catch (err) {
      console.error(
        `${DELETION_ALERT} failed (attempt ${attempt}); see public.deletion_jobs:`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  try {
    await deps.signOut();
  } catch (err) {
    console.error("clearing the session after account deletion failed:", err instanceof Error ? err.message : err);
  }
  return done ? { ok: true } : { ok: false, errorCode: "deletion_pending" };
}
