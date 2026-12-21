import { describe, expect, it } from "vitest";

import { NAV_TYPE, navDirection, navTransitionTypes } from "./nav-direction";

describe("navDirection (DESIGN 7, system-style push/pop)", () => {
  it.each([
    ["/my-taste", "/my-taste/passport"],
    ["/my-taste", "/my-taste/flavors"],
    ["/my-taste", "/my-taste/lists/saved"],
    ["/my-taste", "/settings"],
    ["/settings", "/settings/account"],
    ["/settings/account", "/privacy"],
    ["/today", "/recipe/42"],
    ["/my-taste/lists/saved", "/recipe/42"],
    ["/welcome", "/welcome/email"],
    ["/welcome", "/privacy"],
  ])("%s -> %s is a push", (from, to) => {
    expect(navDirection(from, to)).toBe("push");
  });

  it.each([
    ["/my-taste/passport", "/my-taste"],
    ["/settings", "/my-taste"],
    ["/settings/account", "/settings"],
    ["/recipe/42", "/today"],
    ["/recipe/42", "/my-taste/lists/saved"],
    ["/welcome/email", "/welcome"],
  ])("%s -> %s is a pop", (from, to) => {
    expect(navDirection(from, to)).toBe("pop");
  });

  it.each([
    // Tab switches never slide, from a tab root or from a screen pushed inside another tab.
    ["/today", "/swipe"],
    ["/swipe", "/my-taste"],
    ["/my-taste/passport", "/today"],
    ["/today", "/my-taste/rules"],
    // Siblings at the same level, the same screen, and routes outside the stack map.
    ["/my-taste/passport", "/my-taste/flavors"],
    ["/my-taste", "/my-taste"],
    ["/onboarding", "/today"],
    ["/study/start", "/study/rate"],
    ["/", "/today"],
    ["/today", "/dev/ui"],
  ])("%s -> %s does not slide", (from, to) => {
    expect(navDirection(from, to)).toBe("none");
  });

  it("ignores a trailing slash", () => {
    expect(navDirection("/my-taste/", "/my-taste/passport/")).toBe("push");
  });
});

describe("navTransitionTypes", () => {
  it("tags a push or a pop navigation with its view-transition type", () => {
    expect(navTransitionTypes("/my-taste", "/my-taste/passport", "push", false)).toEqual([NAV_TYPE.push]);
    expect(navTransitionTypes("/my-taste/passport", "/my-taste", "push", false)).toEqual([NAV_TYPE.pop]);
    expect(navTransitionTypes("/today", "/recipe/42", "replace", false)).toEqual([NAV_TYPE.push]);
  });

  it("adds nothing for a tab switch, so no view transition starts", () => {
    expect(navTransitionTypes("/today", "/swipe", "push", false)).toEqual([]);
  });

  it("adds nothing for browser Back/Forward (history traversal is never animated)", () => {
    expect(navTransitionTypes("/my-taste/passport", "/my-taste", "traverse", false)).toEqual([]);
  });

  it("adds nothing under Reduce Motion, so no view transition starts at all", () => {
    expect(navTransitionTypes("/my-taste", "/my-taste/passport", "push", true)).toEqual([]);
    expect(navTransitionTypes("/my-taste/passport", "/my-taste", "push", true)).toEqual([]);
  });
});
