import { describe, expect, it } from "vitest";

import { levelUpToastMessage, stampToastMessage } from "./stamp-toast";

const base = { firstStamp: false, firstForPlace: false, place: null };

describe("stampToastMessage (AC-02-23, AC-06-04)", () => {
  it("names the dish by default", () => {
    expect(stampToastMessage({ ...base }, "Test Noodles")).toBe("Stamped! Test Noodles added to your Passport.");
  });

  it("names the place, with its flag, for the first stamp from a place", () => {
    const place = { iso2: "JP", displayName: "Japan", flag: "\u{1F1EF}\u{1F1F5}" };
    expect(stampToastMessage({ ...base, firstForPlace: true, place }, "Test Noodles")).toBe(
      "Stamped! \u{1F1EF}\u{1F1F5} First stamp from Japan.",
    );
  });

  it("leaves the flag out for a place without one", () => {
    const place = { iso2: "XT", displayName: "Testland", flag: null };
    expect(stampToastMessage({ ...base, firstForPlace: true, place }, "Test Stew")).toBe(
      "Stamped! First stamp from Testland.",
    );
  });

  it("the first stamp ever names the dish, even though its place is new too", () => {
    const place = { iso2: "JP", displayName: "Japan", flag: "\u{1F1EF}\u{1F1F5}" };
    expect(stampToastMessage({ firstStamp: true, firstForPlace: true, place }, "Test Noodles")).toBe(
      "Stamped! Test Noodles added to your Passport.",
    );
  });
});

describe("levelUpToastMessage (AC-06-15)", () => {
  it("names the level with the right article", () => {
    expect(levelUpToastMessage("Taster")).toBe("You're now a Taster.");
    expect(levelUpToastMessage("Explorer")).toBe("You're now an Explorer.");
  });
});
