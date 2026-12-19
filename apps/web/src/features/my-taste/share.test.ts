import { describe, expect, it } from "vitest";

import { identityShareText } from "./share";

describe("identity card share text (AC-05-04, AC-09-10)", () => {
  it("names two tags and the level, exactly as specified", () => {
    expect(
      identityShareText({ tags: ["Warm-spice devotee", "Pickle & tang", "Garlic first"], level: { level: 4, name: "Wanderer" } }),
    ).toBe("I'm a Warm-spice devotee, Pickle & tang eater. Level 4 · Wanderer on Flavor Hunter.");
  });

  it("names the one tag when there is only one", () => {
    expect(identityShareText({ tags: ["Garlic first"], level: { level: 1, name: "Homebody" } })).toBe(
      "I'm a Garlic first eater. Level 1 · Homebody on Flavor Hunter.",
    );
  });

  it("says \"I'm open to anything.\" for the no-standout tag, not \"a Open to anything eater\"", () => {
    expect(identityShareText({ tags: ["Open to anything"], level: { level: 1, name: "Homebody" } })).toBe(
      "I'm open to anything. Level 1 · Homebody on Flavor Hunter.",
    );
  });

  it("uses \"an\" before a tag that starts with a vowel", () => {
    expect(identityShareText({ tags: ["Easy on garlic"], level: { level: 2, name: "Wanderer" } })).toBe(
      "I'm an Easy on garlic eater. Level 2 · Wanderer on Flavor Hunter.",
    );
  });

  it("leaves the tag clause out when there are no tags yet", () => {
    expect(identityShareText({ tags: [], level: { level: 1, name: "Homebody" } })).toBe(
      "Level 1 · Homebody on Flavor Hunter.",
    );
  });

  it("contains no email, rules, allergies or user id, whatever else the caller holds [privacy]", () => {
    const holder = {
      tags: ["Bright & sour", "Chili-forward"],
      level: { level: 2, name: "Taster" },
      email: "maya@example.com",
      userId: "4f1c2a9e-0000-4000-8000-000000000001",
      rules: ["no_peanuts", "vegetarian"],
      displayName: "Maya",
      homes: [{ iso2: "JP", displayName: "Japan", flag: null }],
    };
    const text = identityShareText(holder);
    for (const secret of ["maya@example.com", "@", holder.userId, "peanut", "vegetarian", "Japan", "Maya"]) {
      expect(text).not.toContain(secret);
    }
  });
});
