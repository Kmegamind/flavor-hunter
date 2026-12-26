import { LEDGER_LIST_META, type LedgerList } from "../model";

/**
 * Ledger row actions from the browser (issue 103): POST /api/ledger/remove and POST /api/ledger/restore
 * (src/server/ledger/actions.ts). Each call throws on a network failure or a non-2xx answer.
 */

export interface LedgerActionsApi {
  /** Remove on Liked / Want to eat, Undo on Not for me: the undone signal ids, for the toast's Undo. */
  remove(list: LedgerList, dishId: string): Promise<{ signalIds: string[] }>;
  /** The toast's Undo: puts those signals back. */
  restore(signalIds: readonly string[]): Promise<void>;
  /** The star toggle on Liked (issue 253): Crave (true) or Would order (false). */
  setCrave(dishId: string, crave: boolean): Promise<void>;
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${path} answered ${response.status}`);
  return (await response.json()) as T;
}

export const ledgerActionsApi: LedgerActionsApi = {
  async remove(list, dishId) {
    const { signalIds } = await post<{ signalIds: string[] }>("/api/ledger/remove", { list, dishId });
    return { signalIds };
  },
  async restore(signalIds) {
    await post("/api/ledger/restore", { signalIds });
  },
  async setCrave(dishId, crave) {
    await post("/api/ledger/crave", { dishId, crave });
  },
};

/** The Not for me Undo toast (AC-05-21, exact copy). */
export const MOVED_BACK = "Moved back. We'll show dishes like this again. Your picks update on the next refresh.";

/** The Remove toast on Liked and Want to eat: "Removed from Liked." */
export function removedMessage(list: LedgerList): string {
  return `Removed from ${LEDGER_LIST_META[list].title}.`;
}
