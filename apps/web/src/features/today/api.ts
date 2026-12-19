import type { TodayPicksRequest, TodayPicksResult } from "../../server/today/picks";

/**
 * POST /api/today/picks (issue #63) from the browser. Throws on a network failure or a non-2xx answer; the screen
 * then shows the error state (AC-02-31).
 */
export async function requestTodayPicks(request: TodayPicksRequest): Promise<TodayPicksResult> {
  const response = await fetch("/api/today/picks", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
  });
  if (!response.ok) throw new Error(`today picks answered ${response.status}`);
  return (await response.json()) as TodayPicksResult;
}
