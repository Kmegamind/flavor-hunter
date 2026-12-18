import { describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { ONBOARDING_PATH, TODAY_PATH, routeAfterSignIn } from "./route-after-sign-in";

describe("routeAfterSignIn (AC-09-03)", () => {
  it("sends a user who has not finished onboarding to onboarding", () => {
    expect(routeAfterSignIn({ onboarding_completed_at: null })).toBe(ONBOARDING_PATH);
  });

  it("sends a user who finished onboarding to Today", () => {
    expect(routeAfterSignIn({ onboarding_completed_at: "2026-12-18T10:00:00Z" })).toBe(TODAY_PATH);
  });

  it("sends a user without a profile row yet to onboarding", () => {
    expect(routeAfterSignIn(null)).toBe(ONBOARDING_PATH);
  });

  it("uses the app's onboarding and Today paths", () => {
    expect(ONBOARDING_PATH).toBe("/onboarding");
    expect(TODAY_PATH).toBe("/today");
  });
});
