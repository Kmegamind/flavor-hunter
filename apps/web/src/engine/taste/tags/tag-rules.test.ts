// Issue #245: tag definitions as data (TAG_RULES: slot rules and English names) and the tag naming rules
// (AC-12-19: name the dish, not the person; [main] + [pattern] + [carrier]; AC-05-28; AC-08-24 fixed templates).
// Spec: docs/features/12-taste-model.md, docs/features/05-my-taste.md.
import { describe, expect, it } from "vitest";

import { catalogOf, tagSeries } from "../../../../tests/taste/fixtures";
import { SLOT_NAMES } from "../../config/taste-constants";
import { BANNED_TERMS } from "../../templates/wording";
import { FLAVOUR_DIMENSIONS } from "../../types";
import { createProfile, replay, type TasteEvent } from "../index";
import { TAG_RULES, tagsFor } from "./index";

/**
 * Words that label the person, not the food. From the issue ("Lover, Fan, Foodie, ...") and the retired identity
 * phrases that labelled the person (AC-05-02 retired 2026-12-23: "Warm-spice devotee", "Fresh-herb fan",
 * "Crunch seeker", "Sweet tooth"), plus second-person words (a tag names a dish; AC-12-18 never names the user).
 */
const PERSON_LABELS: readonly RegExp[] = [
  /\blovers?\b/i,
  /\bfans?\b/i,
  /\bfoodies?\b/i,
  /\bdevotees?\b/i,
  /\bseekers?\b/i,
  /\baddicts?\b/i,
  /\benthusiasts?\b/i,
  /\bjunkies?\b/i,
  /\bfiends?\b/i,
  /\bconnoisseurs?\b/i,
  /\baficionados?\b/i,
  /\beaters?\b/i,
  /\bpeople\b/i,
  /\bpersons?\b/i,
  /\btooth\b/i,
  /\bcurious\b/i,
  /\byou\b/i,
  /\byour\b/i,
  /\byou're\b/i,
  /\bi\b/i,
  /\bme\b/i,
  /\bmy\b/i,
];

describe("TAG_RULES: tag definitions as data (AC-12-19)", () => {
  it("is a non-empty list", () => {
    expect(Array.isArray(TAG_RULES)).toBe(true);
    expect(TAG_RULES.length).toBeGreaterThan(0);
  });

  it("has unique tag ids and unique names", () => {
    expect(new Set(TAG_RULES.map((r) => r.tag_id)).size).toBe(TAG_RULES.length);
    expect(new Set(TAG_RULES.map((r) => r.name.toLowerCase())).size).toBe(TAG_RULES.length);
  });

  it("matches only on layer-3 slot values, at least one each, never on a layer-1 dimension", () => {
    for (const r of TAG_RULES) {
      const keys = Object.keys(r.match);
      expect(keys.length, r.tag_id).toBeGreaterThan(0);
      for (const k of keys) {
        expect(SLOT_NAMES as readonly string[], `${r.tag_id}: ${k}`).toContain(k);
        expect(FLAVOUR_DIMENSIONS as readonly string[], `${r.tag_id}: ${k}`).not.toContain(k);
        expect(typeof (r.match as Record<string, unknown>)[k], `${r.tag_id}: ${k}`).toBe("string");
      }
    }
  });
});

describe("tag names follow the naming rules (AC-12-19, AC-05-28, AC-08-24)", () => {
  it.each(TAG_RULES.map((r) => [r.tag_id, r.name]))("%s: %s names the food, never the person", (_id, name) => {
    for (const label of PERSON_LABELS) expect(name, `person label ${label}`).not.toMatch(label);
  });

  it.each(TAG_RULES.map((r) => [r.tag_id, r.name]))("%s: %s uses no banned term (product rule 7)", (_id, name) => {
    for (const banned of BANNED_TERMS) expect(name.toLowerCase(), `banned ${banned}`).not.toMatch(banned);
  });

  it.each(TAG_RULES.map((r) => [r.tag_id, r.name]))(
    "%s: %s is plain English: no digit, no enum spelling, no layer-1 dimension, never salty (AC-12-14)",
    (_id, name) => {
      expect(name.trim().length).toBeGreaterThan(0);
      expect(name).toBe(name.trim());
      expect(name).not.toMatch(/\d/);
      expect(name).not.toMatch(/_/);
      // Dim ids with an underscore are caught above; plain-word dims (sweet, umami) may name a food. Salty never.
      expect(name).not.toMatch(/\bsalty\b/i);
    },
  );

  it("the person-label check catches the labels it is meant to catch", () => {
    for (const bad of ["Braise Lover", "Noodle fan", "Foodie favourite", "Warm-spice devotee", "Sweet tooth", "Your broth"]) {
      expect(PERSON_LABELS.some((re) => re.test(bad)), bad).toBe(true);
    }
    for (const ok of ["Pork in sweet-savoury braise", "Sour-savoury broth with noodles", "Crisp fried chicken"]) {
      expect(PERSON_LABELS.some((re) => re.test(ok)), ok).toBe(false);
    }
  });
});

describe("tagsFor uses TAG_RULES by default", () => {
  it("returns only tags defined in TAG_RULES when no rules are passed", () => {
    // Three Craves on dishes whose slots match the first rule's listed values.
    const first = TAG_RULES[0];
    const m = first.match as Record<string, string | undefined>;
    const dishes = tagSeries("default", 3, {
      main: m.main ?? "pork",
      pattern: m.pattern ?? "sweet_savoury",
      carrier: m.carrier ?? "braise_sauce",
    });
    const catalog = catalogOf(dishes);
    const events: TasteEvent[] = dishes.map((d) => ({ kind: "answer", version_id: d.version_id, answer: "crave" }));
    const tags = tagsFor(replay(createProfile({ home_countries: ["CN"] }), events, catalog), catalog, {
      isEligible: () => true,
    });
    const known = new Set(TAG_RULES.map((r) => r.tag_id));
    for (const t of tags) expect(known.has(t.tag_id), t.tag_id).toBe(true);
  });
});
