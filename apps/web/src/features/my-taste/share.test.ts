import { describe, expect, it } from "vitest";

import { identityShareText } from "./share";

// Issue #253: AC-05-04 revised 2026-12-23. The text is "My taste: {tag}, {tag}. Level {n} · {name} on Flavor Hunter.",
// or without the tag part when there is none; the tags are taste-profile tags named after the food (AC-05-28), so the
// old "I'm a … eater" and "Open to anything" forms are gone (AC-05-02 retired).
describe("identity card share text (AC-05-04, AC-09-10)", () => {
  it("names two tags and the level, exactly as specified", () => {
    expect(
      identityShareText({ tags: ["Hot & sour broth", "Crispy & sauced", "Noodle soups"], level: { level: 4, name: "Wanderer" } }),
    ).toBe("My taste: Hot & sour broth, Crispy & sauced. Level 4 · Wanderer on Flavor Hunter.");
  });

  it("names the one tag when there is only one", () => {
    expect(identityShareText({ tags: ["Noodle soups"], level: { level: 1, name: "Homebody" } })).toBe(
      "My taste: Noodle soups. Level 1 · Homebody on Flavor Hunter.",
    );
  });

  it("keeps a tag that starts with a vowel as it is (no article, no person label)", () => {
    const text = identityShareText({ tags: ["Umami broth"], level: { level: 2, name: "Wanderer" } });
    expect(text).toBe("My taste: Umami broth. Level 2 · Wanderer on Flavor Hunter.");
    expect(text).not.toMatch(/\bI'm\b|\beater\b/);
  });

  it("leaves the tag part out when there are no tags yet", () => {
    expect(identityShareText({ tags: [], level: { level: 1, name: "Homebody" } })).toBe(
      "Level 1 · Homebody on Flavor Hunter.",
    );
  });

  it("contains no email, rules, allergies, user id or homes, whatever else the caller holds [privacy]", () => {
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
    for (const secret of ["maya@example.com", "@", holder.userId, "peanut", "vegetarian", "Japan"]) {
      expect(text).not.toContain(secret);
    }
  });
});
