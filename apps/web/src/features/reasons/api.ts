import type { ReasonAnswer } from "../../server/ai/reasons/reasons";

/**
 * POST /api/reasons and /api/reasons/report (issue #83) from the browser. Both throw on a network failure or a
 * non-2xx answer; the card then keeps its template reason (or, for a report, shows the reason again).
 */
export interface ReasonsApi {
  fetch(dishIds: readonly string[]): Promise<ReasonAnswer[]>;
  report(dishId: string, text: string): Promise<void>;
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

export const reasonsApi: ReasonsApi = {
  async fetch(dishIds) {
    const body = (await (await post("/api/reasons", { dishIds })).json()) as { reasons?: ReasonAnswer[] };
    return Array.isArray(body.reasons) ? body.reasons : [];
  },
  async report(dishId, text) {
    await post("/api/reasons/report", { dishId, text });
  },
};
