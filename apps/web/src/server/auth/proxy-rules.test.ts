import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { proxyRedirect } from "./proxy-rules";

describe("proxyRedirect", () => {
  it.each(["/onboarding", "/today", "/swipe", "/my-taste", "/my-taste/passport", "/settings"])(
    "sends a signed-out visitor from %s to the welcome screen",
    (pathname) => expect(proxyRedirect({ pathname, signedIn: false })).toBe("welcome"),
  );

  it.each(["/onboarding", "/today/x", "/settings"])("lets a signed-in user open %s", (pathname) =>
    expect(proxyRedirect({ pathname, signedIn: true })).toBeNull(),
  );

  it("sends a signed-in user away from the welcome screens", () => {
    expect(proxyRedirect({ pathname: "/welcome", signedIn: true })).toBe("after-sign-in");
    expect(proxyRedirect({ pathname: "/welcome/email", signedIn: true })).toBe("after-sign-in");
  });

  it("shows the welcome screens to a signed-out visitor", () => {
    expect(proxyRedirect({ pathname: "/welcome", signedIn: false })).toBeNull();
    expect(proxyRedirect({ pathname: "/welcome/email", signedIn: false })).toBeNull();
  });

  it("sends the home page to the welcome screen or into the app", () => {
    expect(proxyRedirect({ pathname: "/", signedIn: false })).toBe("welcome");
    expect(proxyRedirect({ pathname: "/", signedIn: true })).toBe("after-sign-in");
  });

  it.each(["/auth/callback", "/api/health", "/privacy", "/todayish", "/welcomed"])(
    "leaves %s alone",
    (pathname) => {
      expect(proxyRedirect({ pathname, signedIn: false })).toBeNull();
      expect(proxyRedirect({ pathname, signedIn: true })).toBeNull();
    },
  );
});
