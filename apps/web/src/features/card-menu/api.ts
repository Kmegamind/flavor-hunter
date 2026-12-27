import type { CardSignalRequest, CardSignalResult, CardSignalUndoResult } from "../../server/signals/card-signals";

/**
 * POST /api/signals and /api/signals/undo (issues 71 and 251) from the browser. Both throw on a network failure or a
 * non-2xx answer; the menu then says "Couldn't save. Try again." and changes nothing on the card.
 */
export type CardSignalBody = Omit<CardSignalRequest, "slot" | "sessionId" | "shown"> & {
  readonly slot?: number;
  readonly sessionId?: string;
  /** Every card as the Today screen shows it (AC-02-27, AC-07-18). */
  readonly shown?: CardSignalRequest["shown"];
};

export interface CardSignalApi {
  send(body: CardSignalBody): Promise<CardSignalResult>;
  /**
   * Undo (PRD rule 4). For a Not for me pass the card's slot and session: the answer's `restored` is the old dish
   * re-checked against the user's rules now, or null (issue 227, AC-02-36). A stand-in may answer nothing.
   */
  undo(signalId: string, where?: { slot: number; sessionId: string }): Promise<CardSignalUndoResult | void>;
}

async function post(url: string, body: unknown): Promise<Response> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response;
}

export const cardSignalApi: CardSignalApi = {
  async send(body) {
    return (await (await post("/api/signals", body)).json()) as CardSignalResult;
  },
  async undo(signalId, where) {
    return (await (await post("/api/signals/undo", { signalId, ...where })).json()) as CardSignalUndoResult;
  },
};
