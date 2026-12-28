/**
 * Polish A2: the shared description chooser (docs/features/03-swipe.md AC-03-06, revised in 432b0ac, coordinator
 * default 2026-12-28). One function decides which text is a card's description, for the Swipe card, the detail sheet
 * and the Today card: a `version_note` that reads as a sentence (8 or more words, or ending with a period) becomes the
 * one description and is not repeated as the small line under the variant label; a shorter note (a qualifier such as
 * "with pork") stays as that small line and the catalog or AI description shows as usual.
 *
 * Pinned interface (see the A2 tests.md; matches the implementer's ./version.ts):
 *   - `isSentenceNote(note: string | null | undefined): boolean`: words are runs of non-space characters in the
 *     trimmed note; true when there are 8 or more, or the trimmed note ends with ".".
 *   - `chooseCardText({ description, originBlurb?, version? }): { description, fromVersionNote, version }`. A sentence
 *     note -> the note is the description, `fromVersionNote` true, and `version` keeps only the label (null when there
 *     is no label); otherwise the origin blurb or the description, `fromVersionNote` false, `version` unchanged.
 */
import { describe, expect, it } from "vitest";

import { chooseCardText, isSentenceNote } from "./version";

const SEVEN = "cooked with pork belly and pickled greens";
const EIGHT = "slow cooked with pork belly and pickled greens";
const LAKSA_NOTE =
  "Yellow noodles and rice vermicelli in a coconut curry broth from a chilli-lemongrass-galangal-shrimp-paste rempah, with prawns, cockles, tofu puffs, fish cake and bean sprouts, topped with laksa leaf and sambal.";
const CATALOG = "A main dish from Singapore.";

describe("isSentenceNote (AC-03-06)", () => {
  it("the fixtures count as 7 and 8 words", () => {
    expect(SEVEN.split(/\s+/)).toHaveLength(7);
    expect(EIGHT.split(/\s+/)).toHaveLength(8);
  });

  it("is false for a short qualifier", () => {
    expect(isSentenceNote("with pork")).toBe(false);
    expect(isSentenceNote("Katong style, cut noodles")).toBe(false);
  });

  it("is false at 7 words without a period and true at 8 words (the boundary)", () => {
    expect(isSentenceNote(SEVEN)).toBe(false);
    expect(isSentenceNote(EIGHT)).toBe(true);
  });

  it("counts words on the trimmed note, split on any run of spaces", () => {
    expect(isSentenceNote(`  ${SEVEN.replace(/ /g, "   ")}  `)).toBe(false);
    expect(isSentenceNote(`\t${EIGHT.replace(/ /g, "\n")} `)).toBe(true);
  });

  it("is true for a short note that ends with a period, also with trailing spaces", () => {
    expect(isSentenceNote("With pork.")).toBe(true);
    expect(isSentenceNote("Fried. ")).toBe(true);
    expect(isSentenceNote(`${SEVEN}.`)).toBe(true);
  });

  it("is false for other end marks under 8 words (only a period counts)", () => {
    expect(isSentenceNote("with pork!")).toBe(false);
    expect(isSentenceNote("with pork,")).toBe(false);
    expect(isSentenceNote("with pork...")).toBe(true);
  });

  it("is false for a missing or empty note", () => {
    expect(isSentenceNote(null)).toBe(false);
    expect(isSentenceNote(undefined)).toBe(false);
    expect(isSentenceNote("")).toBe(false);
    expect(isSentenceNote("   ")).toBe(false);
  });

  it("is true for the Laksa note that the owner saw twice", () => {
    expect(isSentenceNote(LAKSA_NOTE)).toBe(true);
  });
});

describe("chooseCardText (AC-03-06)", () => {
  it("a sentence note becomes the description and is not kept as the small line; the label stays", () => {
    expect(chooseCardText({ description: CATALOG, version: { label: "curry laksa", note: LAKSA_NOTE } })).toEqual({
      description: LAKSA_NOTE,
      fromVersionNote: true,
      version: { label: "curry laksa", note: null },
    });
  });

  it("a sentence note without a label leaves no version line", () => {
    expect(chooseCardText({ description: CATALOG, version: { label: null, note: LAKSA_NOTE } })).toEqual({
      description: LAKSA_NOTE,
      fromVersionNote: true,
      version: null,
    });
  });

  it("an 8-word note with no period becomes the description; a 7-word note stays the small line", () => {
    expect(chooseCardText({ description: CATALOG, version: { label: "Braised", note: EIGHT } })).toMatchObject({
      description: EIGHT,
      fromVersionNote: true,
      version: { label: "Braised", note: null },
    });
    expect(chooseCardText({ description: CATALOG, version: { label: "Braised", note: SEVEN } })).toEqual({
      description: CATALOG,
      fromVersionNote: false,
      version: { label: "Braised", note: SEVEN },
    });
  });

  it("a short note ending with a period becomes the description", () => {
    expect(chooseCardText({ description: CATALOG, version: { label: "With pork", note: "With pork." } })).toMatchObject({
      description: "With pork.",
      fromVersionNote: true,
    });
  });

  it("a short qualifier stays the small line and the catalog or AI description shows as usual", () => {
    expect(chooseCardText({ description: CATALOG, version: { label: "Pork", note: "with pork" } })).toEqual({
      description: CATALOG,
      fromVersionNote: false,
      version: { label: "Pork", note: "with pork" },
    });
    const ai = "Thin rice noodles in a sour fish broth.";
    expect(chooseCardText({ description: ai, version: { label: "Pork", note: "with pork" } })).toMatchObject({
      description: ai,
      fromVersionNote: false,
    });
  });

  it("a sentence note wins over the origin blurb; with a short note the blurb still replaces the description", () => {
    const blurb = "Street hawkers made it famous.";
    expect(chooseCardText({ description: CATALOG, originBlurb: blurb, version: { label: "curry laksa", note: LAKSA_NOTE } })).toMatchObject({
      description: LAKSA_NOTE,
      fromVersionNote: true,
    });
    expect(chooseCardText({ description: CATALOG, originBlurb: blurb, version: { label: "Pork", note: "with pork" } })).toMatchObject({
      description: blurb,
      fromVersionNote: false,
    });
  });

  it("no version line, or a label without a note: the description as given", () => {
    expect(chooseCardText({ description: CATALOG, version: null })).toEqual({ description: CATALOG, fromVersionNote: false, version: null });
    expect(chooseCardText({ description: CATALOG })).toEqual({ description: CATALOG, fromVersionNote: false, version: null });
    expect(chooseCardText({ description: CATALOG, version: { label: "With egg", note: null } })).toEqual({
      description: CATALOG,
      fromVersionNote: false,
      version: { label: "With egg", note: null },
    });
  });

  it("a sentence note wins even over an empty description (the Today card has none)", () => {
    expect(chooseCardText({ description: "", version: { label: "curry laksa", note: LAKSA_NOTE } })).toMatchObject({
      description: LAKSA_NOTE,
      fromVersionNote: true,
    });
  });
});
