import { describe, expect, it } from "vitest";

import { parseSignInErrorKind, signInErrorMessage } from "./sign-in-errors";

describe("sign-in error messages (AC-09-04)", () => {
  it("says the link has expired, in the PRD's words", () => {
    expect(signInErrorMessage("expired")).toBe("That link has expired. Send a new one.");
  });

  it("has a plain message for a cancelled sign-in and for any other failure", () => {
    expect(signInErrorMessage("cancelled")).toBe("Sign-in was cancelled. Try again.");
    expect(signInErrorMessage("failed")).toBe("We couldn't sign you in. Try again.");
  });
});

describe("parseSignInErrorKind", () => {
  it.each(["expired", "cancelled", "failed"] as const)("reads %s", (k) =>
    expect(parseSignInErrorKind(k)).toBe(k),
  );

  it("ignores anything else, so the URL cannot put arbitrary text on the screen", () => {
    expect(parseSignInErrorKind(undefined)).toBeNull();
    expect(parseSignInErrorKind("<script>")).toBeNull();
    expect(parseSignInErrorKind(["expired", "failed"])).toBe("expired");
  });
});
