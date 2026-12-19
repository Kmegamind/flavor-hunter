import type { RevertResult, SwapRequest, SwapResult } from "../../server/swaps/swaps";

/**
 * POST /api/swaps and /api/swaps/revert (issue #84) from the browser. Both throw on a network failure or a non-2xx
 * answer; a 409 from /api/swaps (no such swap now, e.g. a rule changed since the picks were built) throws
 * SwapUnavailableError so the card can say so.
 */
export interface SwapApi {
  apply(body: SwapRequest): Promise<SwapResult>;
  revert(swapId: string): Promise<RevertResult>;
}

export class SwapUnavailableError extends Error {
  constructor() {
    super("swap unavailable");
    this.name = "SwapUnavailableError";
  }
}

async function post(url: string, body: unknown): Promise<Response> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (response.status === 409) throw new SwapUnavailableError();
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response;
}

export const swapApi: SwapApi = {
  async apply(body) {
    return (await (await post("/api/swaps", body)).json()) as SwapResult;
  },
  async revert(swapId) {
    return (await (await post("/api/swaps/revert", { swapId })).json()) as RevertResult;
  },
};
