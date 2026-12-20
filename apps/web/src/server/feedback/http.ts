import "server-only";

/** Small helpers shared by the feedback route handlers (src/server/feedback/). */

export const UUID = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i;

export const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

/** The request's JSON object body, or null when it is not one. */
export async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await request.json();
    return typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function unavailable(err: unknown): Response {
  // Server log only; the client never sees internals.
  console.error("feedback request failed", err instanceof Error ? err.message : err);
  return json({ error: "feedback_unavailable" }, 503);
}
