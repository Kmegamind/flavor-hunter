import "server-only";

/**
 * "Not right" on a taste-profile tag and its Undo, on the server (issue 253; docs/features/05-my-taste.md AC-05-28 and
 * the `tag_hidden` event; 12 AC-12-20; PRD rule 4). Hiding stores a live `user_hidden_tags` row (hiding a hidden tag
 * changes nothing); Undo sets its `undone_at` and keeps the row. The Taste profile reads the live rows
 * (./taste-profile.ts). Routes: POST /api/my-taste/tags/hide and POST /api/my-taste/tags/unhide, body `{ tagId }`.
 */

export interface TagActionDeps {
  /** The verified signed-in user's id, or null. */
  sessionUserId(): Promise<string | null>;
  /** A live `user_hidden_tags` row for the tag; nothing changes when one exists. */
  hide(userId: string, tagId: string): Promise<void>;
  /** Sets `undone_at` on the tag's live row (the row is kept). */
  unhide(userId: string, tagId: string): Promise<void>;
  logEvent(userId: string, eventName: string, props: Record<string, unknown>): Promise<void>;
}

/** The `user_hidden_tags.tag_id` check: 1 to 100 characters, not blank. */
const MAX_TAG_ID = 100;

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

async function tagIdOf(request: Request): Promise<string | null> {
  try {
    const body: unknown = await request.json();
    if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
    const tagId = (body as Record<string, unknown>).tagId;
    return typeof tagId === "string" && tagId.trim().length > 0 && tagId.length <= MAX_TAG_ID ? tagId : null;
  } catch {
    return null;
  }
}

async function respond(
  request: Request,
  deps: TagActionDeps,
  act: (userId: string, tagId: string) => Promise<void>,
  what: string,
): Promise<Response> {
  const userId = await deps.sessionUserId();
  if (!userId) return json({ error: "unauthorized" }, 401);
  const tagId = await tagIdOf(request);
  if (tagId === null) return json({ error: "bad_request" }, 400);
  try {
    await act(userId, tagId);
  } catch (err) {
    console.error(`${what} failed`, err instanceof Error ? err.message : err);
    return json({ error: "unavailable" }, 503);
  }
  return json({ tagId });
}

/** POST /api/my-taste/tags/hide: 401 signed out, 400 bad body, 503 store failure; 200 `{ tagId }`. Logs `tag_hidden`. */
export function hideTagResponse(request: Request, deps: TagActionDeps): Promise<Response> {
  return respond(
    request,
    deps,
    async (userId, tagId) => {
      await deps.hide(userId, tagId);
      try {
        await deps.logEvent(userId, "tag_hidden", { tag_id: tagId });
      } catch (err) {
        console.error("tag_hidden event failed", err instanceof Error ? err.name : "unknown");
      }
    },
    "hiding a tag",
  );
}

/** POST /api/my-taste/tags/unhide (the toast's Undo): 401 signed out, 400 bad body, 503 store failure; 200. */
export function unhideTagResponse(request: Request, deps: TagActionDeps): Promise<Response> {
  return respond(request, deps, (userId, tagId) => deps.unhide(userId, tagId), "unhiding a tag");
}
