// @vitest-environment jsdom
/**
 * Issue #300 (AC-02-14, AC-03-06): the dish card (Today and Swipe) shows the version's `variant_label` and
 * `version_note` after the native-script name and before the description, only when the model carries a version
 * line. Interface: `DishCardModel.version?: { label: string | null; note: string | null } | null`, drawn as
 * `data-part="variant-label"` and `data-part="version-note"`; a null part draws no element (no empty line).
 * Polish A2 (AC-03-06, 432b0ac): only a short note (under 8 words, no closing period) stays as that small line; a
 * sentence-length note becomes the card's one description (./description.test.ts pins the chooser).
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { DishCard, type DishCardModel } from "./dish-card";

afterEach(cleanup);

const card = (over: Record<string, unknown> = {}): DishCardModel =>
  ({
    name: "Synthetic fried rice",
    nativeName: { text: "\u7092\u98ef", lang: "zh" },
    description: "Rice tossed hot in a wok.",
    emoji: null,
    tileHue: 30,
    place: { name: "Testland", flag: null },
    tag: null,
    meta: null,
    reason: "",
    flavourRows: [],
    ...over,
  }) as DishCardModel;

const partsOf = (root: HTMLElement) => [...root.querySelectorAll("[data-part]")].map((el) => el.getAttribute("data-part"));

describe("dish card version line (#300, AC-02-14, AC-03-06)", () => {
  it("shows the label and the note after the native name and before the description", () => {
    render(<DishCard card={card({ version: { label: "With egg", note: "wok-tossed with a whole egg" } })} />);
    const article = screen.getByRole("article");
    const parts = partsOf(article);
    const at = (p: string) => parts.indexOf(p);
    expect(at("variant-label")).toBeGreaterThan(at("native-name"));
    expect(at("version-note")).toBe(at("variant-label") + 1);
    expect(at("description")).toBe(at("version-note") + 1);
    expect(article.querySelector('[data-part="variant-label"]')?.textContent).toBe("With egg");
    expect(article.querySelector('[data-part="version-note"]')?.textContent).toBe("wok-tossed with a whole egg");
  });

  it("draws no note element when the note is null (no empty line), and keeps the label", () => {
    render(<DishCard card={card({ version: { label: "With egg", note: null } })} />);
    const article = screen.getByRole("article");
    expect(article.querySelector('[data-part="version-note"]')).toBeNull();
    expect(article.querySelector('[data-part="variant-label"]')?.textContent).toBe("With egg");
  });

  it("draws no label element when only the note is known", () => {
    render(<DishCard card={card({ version: { label: null, note: "wok-tossed with a whole egg" } })} />);
    const article = screen.getByRole("article");
    expect(article.querySelector('[data-part="variant-label"]')).toBeNull();
    expect(article.querySelector('[data-part="version-note"]')?.textContent).toBe("wok-tossed with a whole egg");
  });

  it.each([null, undefined])("draws neither part for a single-version concept (version %s)", (version) => {
    render(<DishCard card={card({ version })} />);
    const parts = partsOf(screen.getByRole("article"));
    expect(parts).not.toContain("variant-label");
    expect(parts).not.toContain("version-note");
  });

  it("a sentence-length note is the description, drawn once at body size, with no small version-note line (AC-03-06, polish A2)", () => {
    const note = "Rice tossed hot in a wok with a whole egg and spring onion.";
    render(<DishCard card={card({ version: { label: "With egg", note } })} />);
    const article = screen.getByRole("article");
    expect(article.querySelector('[data-part="version-note"]')).toBeNull();
    expect(article.querySelector('[data-part="variant-label"]')?.textContent).toBe("With egg");
    const description = article.querySelector('[data-part="description"]');
    expect(description?.textContent).toBe(note);
    expect(description?.className).toMatch(/(^|\s)text-body(\s|$)/);
    expect(description?.className ?? "").not.toMatch(/line-clamp-(?!none)/);
    expect(article.textContent?.split(note)).toHaveLength(2);
    expect(article.textContent).not.toContain("Rice tossed hot in a wok.");
  });
});
