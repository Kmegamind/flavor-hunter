import { describe, expect, it } from "vitest";
import { APP_NAME, TAGLINE, pageTitle } from "./site";

describe("pageTitle", () => {
  it("returns the app name when no section is given", () => {
    expect(pageTitle()).toBe("Flavor Hunter");
  });

  it("puts the section first, then the app name", () => {
    expect(pageTitle("Profile")).toBe("Profile · Flavor Hunter");
  });

  it("ignores a blank or whitespace-only section", () => {
    expect(pageTitle("")).toBe(APP_NAME);
    expect(pageTitle("   ")).toBe(APP_NAME);
  });

  it("trims surrounding whitespace from the section", () => {
    expect(pageTitle("  Home  ")).toBe("Home · Flavor Hunter");
  });
});

describe("TAGLINE", () => {
  it("is the agreed one-line pitch", () => {
    expect(TAGLINE).toBe("Taste the world. Keep a taste of home.");
  });
});
