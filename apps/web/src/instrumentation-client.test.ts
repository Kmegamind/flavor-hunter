// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const added: string[] = [];
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  addTransitionType: (type: string) => added.push(type),
}));

import { onRouterTransitionStart } from "./instrumentation-client";

function setReducedMotion(reduce: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: reduce && query.includes("prefers-reduced-motion: reduce"),
    media: query,
  })) as unknown as typeof window.matchMedia;
}

beforeEach(() => {
  added.length = 0;
  setReducedMotion(false);
  window.history.replaceState(null, "", "/my-taste");
});
afterEach(() => window.history.replaceState(null, "", "/"));

describe("onRouterTransitionStart (issue 220)", () => {
  it("tags a Link or router.push navigation one level deeper as a push", () => {
    onRouterTransitionStart("/my-taste/passport", "push");
    expect(added).toEqual(["nav-push"]);
  });

  it("reads absolute URLs and ignores the query", () => {
    window.history.replaceState(null, "", "/my-taste/passport");
    onRouterTransitionStart(`${window.location.origin}/my-taste?x=1`, "push");
    expect(added).toEqual(["nav-pop"]);
  });

  it("adds nothing on a tab switch, on history traversal, or under Reduce Motion", () => {
    onRouterTransitionStart("/today", "push");
    onRouterTransitionStart("/my-taste/passport", "traverse");
    setReducedMotion(true);
    onRouterTransitionStart("/my-taste/passport", "push");
    expect(added).toEqual([]);
  });
});
