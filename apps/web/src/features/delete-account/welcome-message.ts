/**
 * The welcome screen's account messages (issue 106; AC-09-14, AC-09-15; DESIGN 6.1): `?account=deleted` after a
 * finished deletion (secondary text), `?account=deletion-pending` when the server is still retrying (error text).
 */
export const DELETED_PARAM = "deleted";
export const PENDING_PARAM = "deletion-pending";

export const ACCOUNT_DELETED_MESSAGE = "Your account was deleted.";
export const DELETION_PENDING_MESSAGE = "We couldn't finish deleting your account. We'll keep trying.";

export function accountMessage(param: string | string[] | undefined): { text: string; error: boolean } | null {
  if (param === DELETED_PARAM) return { text: ACCOUNT_DELETED_MESSAGE, error: false };
  if (param === PENDING_PARAM) return { text: DELETION_PENDING_MESSAGE, error: true };
  return null;
}
