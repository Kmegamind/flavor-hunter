/**
 * Issue #253: "Not right" on a taste-profile tag and its Undo, on the server (docs/features/05-my-taste.md AC-05-28 and
 * the `tag_hidden` analytics event; 12 AC-12-20; PRD rule 4: every signal can be undone in one tap).
 *
 * Interface these tests pin (src/server/my-taste/tag-actions.ts; routes POST /api/my-taste/tags/hide and
 * POST /api/my-taste/tags/unhide call them):
 *
 *   hideTagResponse(request: Request, deps: TagActionDeps): Promise<Response>     body { tagId: string }
 *   unhideTagResponse(request: Request, deps: TagActionDeps): Promise<Response>   body { tagId: string }
 *   TagActionDeps = {
 *     sessionUserId(): Promise<string | null>
 *     hide(userId, tagId): Promise<void>      a live `user_hidden_tags` row; hiding a hidden tag changes nothing
 *     unhide(userId, tagId): Promise<void>    sets `undone_at` on the live row (the row is kept)
 *     logEvent(userId, eventName, props): Promise<void>
 *   }
 *   Answers: 200 on success; 401 when signed out; 400 for a body without a non-empty string `tagId` (at most 100
 *   characters, the table check). A lost event never fails the action.
 *
 * The database half (the table is really written and read back) is in tests/db/my-taste-lists.test.ts.
 */
import { describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { hideTagResponse, unhideTagResponse, type TagActionDeps } from "./tag-actions";

function fake(user: string | null = "u1") {
  const hidden = new Set<string>();
  const events: { name: string; props: Record<string, unknown> }[] = [];
  const deps: TagActionDeps = {
    sessionUserId: async () => user,
    hide: vi.fn(async (_u: string, tagId: string) => {
      hidden.add(tagId);
    }),
    unhide: vi.fn(async (_u: string, tagId: string) => {
      hidden.delete(tagId);
    }),
    logEvent: async (_u, name, props) => {
      events.push({ name, props });
    },
  };
  return { deps, hidden, events };
}

const post = (path: string, body: unknown) =>
  new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

describe("hideTagResponse: Not right (AC-05-28, AC-12-20)", () => {
  it("stores the tag as hidden for the signed-in user and logs tag_hidden with its tag id", async () => {
    const f = fake();
    const res = await hideTagResponse(post("/api/my-taste/tags/hide", { tagId: "pc_sour_spicy_broth" }), f.deps);
    expect(res.status).toBe(200);
    expect(f.deps.hide).toHaveBeenCalledWith("u1", "pc_sour_spicy_broth");
    expect([...f.hidden]).toEqual(["pc_sour_spicy_broth"]);
    expect(f.events).toEqual([{ name: "tag_hidden", props: expect.objectContaining({ tag_id: "pc_sour_spicy_broth" }) }]);
  });

  it("answers 401 when signed out and stores nothing", async () => {
    const f = fake(null);
    const res = await hideTagResponse(post("/api/my-taste/tags/hide", { tagId: "x" }), f.deps);
    expect(res.status).toBe(401);
    expect(f.deps.hide).not.toHaveBeenCalled();
  });

  it.each([[{}], [{ tagId: "" }], [{ tagId: 3 }], [{ tagId: "x".repeat(101) }], ["not json"]])(
    "answers 400 for a bad body (%j) and stores nothing",
    async (body) => {
      const f = fake();
      const res = await hideTagResponse(post("/api/my-taste/tags/hide", body), f.deps);
      expect(res.status).toBe(400);
      expect(f.deps.hide).not.toHaveBeenCalled();
    },
  );

  it("a lost event does not fail the action", async () => {
    const f = fake();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await hideTagResponse(post("/api/my-taste/tags/hide", { tagId: "t1" }), {
      ...f.deps,
      logEvent: () => Promise.reject(new Error("lost")),
    });
    error.mockRestore();
    expect(res.status).toBe(200);
    expect([...f.hidden]).toEqual(["t1"]);
  });
});

describe("unhideTagResponse: the toast's Undo (AC-05-28, PRD rule 4)", () => {
  it("brings the tag back for the signed-in user", async () => {
    const f = fake();
    await hideTagResponse(post("/api/my-taste/tags/hide", { tagId: "t1" }), f.deps);
    const res = await unhideTagResponse(post("/api/my-taste/tags/unhide", { tagId: "t1" }), f.deps);
    expect(res.status).toBe(200);
    expect(f.deps.unhide).toHaveBeenCalledWith("u1", "t1");
    expect([...f.hidden]).toEqual([]);
  });

  it("answers 401 when signed out and changes nothing", async () => {
    const f = fake(null);
    const res = await unhideTagResponse(post("/api/my-taste/tags/unhide", { tagId: "t1" }), f.deps);
    expect(res.status).toBe(401);
    expect(f.deps.unhide).not.toHaveBeenCalled();
  });

  it("answers 400 for a bad body", async () => {
    const f = fake();
    const res = await unhideTagResponse(post("/api/my-taste/tags/unhide", { tag: "t1" }), f.deps);
    expect(res.status).toBe(400);
    expect(f.deps.unhide).not.toHaveBeenCalled();
  });
});
