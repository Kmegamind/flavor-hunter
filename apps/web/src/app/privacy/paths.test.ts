/**
 * Issue #104 (AC-09-16): the Privacy page is pushed from the welcome screen and from Settings, so its Back link
 * returns to whichever opened it. Settings links with `?from=settings`; anything else goes back to the welcome screen.
 */
import { describe, expect, it } from "vitest";

import { PRIVACY_FROM_SETTINGS_HREF, PRIVACY_PATH, privacyBack } from "./paths";

describe("Privacy paths (AC-09-16)", () => {
  it("lives at /privacy, and Settings opens it with from=settings", () => {
    expect(PRIVACY_PATH).toBe("/privacy");
    expect(PRIVACY_FROM_SETTINGS_HREF).toBe("/privacy?from=settings");
  });

  it("goes back to Settings when Settings opened it", () => {
    expect(privacyBack("settings")).toEqual({ href: "/settings", label: "Settings" });
  });

  it.each([undefined, "", "welcome", "https://example.test", ["settings", "x"]])(
    "goes back to the welcome screen otherwise (%j)",
    (from) => {
      expect(privacyBack(from)).toEqual({ href: "/welcome", label: "Welcome" });
    },
  );
});
