// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { decodedSrc, DESIGN_EAT_FORMAT_ICONS, DESIGN_PLATE_ICON, DISH_FORMS_URL } from "../../../tests/dish-forms/design-table";

import { DishCard, type DishCardModel } from "./dish-card";

afterEach(cleanup);

const FLAG_JP = "\u{1F1EF}\u{1F1F5}";

const card = (over: Partial<DishCardModel> = {}): DishCardModel => ({
  name: "Oyakodon",
  nativeName: { text: "\u89aa\u5b50\u4e3c", lang: "ja" },
  description: "Chicken and egg simmered in a sweet soy broth over rice.",
  emoji: "\u{1F35A}",
  tileHue: 30,
  place: { name: "Japan", flag: FLAG_JP },
  tag: "taste_of_home",
  meta: { icon: "clock", text: "25 min · Easy" },
  reason: "Sweet soy and soft egg, a taste of home.",
  flavourRows: [
    { label: "Sweet", level: 3, note: "just_right" },
    { label: "Umami", level: 4, note: null },
    { label: "Salty", level: 2, note: "bolder" },
  ],
  ...over,
});

/** The card's parts in DOM order. */
const partsOf = (root: HTMLElement) => [...root.querySelectorAll("[data-part]")].map((el) => el.getAttribute("data-part"));

describe("dish card (AC-02-14)", () => {
  it("shows its parts in the order of AC-02-14", () => {
    render(<DishCard card={card()} slots={{ dietTags: <span>Has meat</span>, safetyNotes: <span>Check with the cook.</span> }} />);
    const parts = partsOf(screen.getByRole("article"));
    expect(parts).toEqual([
      "tile",
      "origin",
      "tag",
      "name",
      "native-name",
      "description",
      "meta",
      "reason",
      "flavour",
      "diet-tags",
      "safety-notes",
      "actions",
      "swaps",
    ]);
    // Eat this, Recipe and the overflow menu, in that order, inside the actions row.
    const actions = screen.getByRole("article").querySelector('[data-part="actions"]') as HTMLElement;
    expect(within(actions).getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.textContent)).toEqual([
      "Eat this",
      "Recipe",
      "More for Oyakodon",
    ]);
  });

  it("names the card after the dish and the origin for screen readers", () => {
    render(<DishCard card={card()} />);
    expect(screen.getByRole("article", { name: "Oyakodon" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Oyakodon" })).toBeTruthy();
    const origin = screen.getByRole("article").querySelector('[data-part="origin"]')!;
    // Read as "Origin: Japan": the mark is hidden, a screen-reader-only lead-in names the line.
    expect(origin.textContent).toBe(`Origin: ${FLAG_JP} Japan`);
    expect(origin.querySelector(".sr-only")!.textContent).toBe("Origin: ");
    expect(origin.querySelector('[aria-hidden="true"]')!.textContent).toBe(FLAG_JP);
  });

  it("shows the location icon when the place has no flag", () => {
    render(<DishCard card={card({ place: { name: "Testland", flag: null } })} />);
    const origin = screen.getByRole("article").querySelector('[data-part="origin"]')!;
    expect(origin.textContent).toBe("Origin:  Testland");
    expect(origin.querySelector("svg")).not.toBeNull();
  });

  it("sets lang on the native-script name", () => {
    render(<DishCard card={card()} />);
    const native = screen.getByText("\u89aa\u5b50\u4e3c");
    expect(native.getAttribute("lang")).toBe("ja");
  });

  it("leaves the native name out when it is not known", () => {
    render(<DishCard card={card({ nativeName: null })} />);
    expect(partsOf(screen.getByRole("article"))).not.toContain("native-name");
  });

  it("shows at most one context tag, with its words", () => {
    render(<DishCard card={card({ tag: "new_for_you" })} />);
    const tag = screen.getByRole("article").querySelector('[data-part="tag"]')!;
    expect(tag.textContent).toBe("New for you");
    cleanup();
    render(<DishCard card={card({ tag: null })} />);
    expect(partsOf(screen.getByRole("article"))).not.toContain("tag");
  });

  it("omits the meta line when there is none (Eat out with an empty availability field, AC-02-16)", () => {
    render(<DishCard card={card({ meta: null })} />);
    expect(partsOf(screen.getByRole("article"))).not.toContain("meta");
  });

  it("shows the meta words", () => {
    render(<DishCard card={card({ meta: { icon: "basket", text: "5 key ingredients · Easy" } })} />);
    expect(screen.getByText("5 key ingredients · Easy")).toBeTruthy();
  });

  it("shows no distance, price, open status or Find a spot (AC-02-16)", () => {
    render(<DishCard card={card({ meta: { icon: "fork", text: "Findable" } })} />);
    expect(screen.getByRole("article").textContent).not.toMatch(/find a spot|open now|closed|miles|km\b|\$/i);
  });

  it("leads the reason with Why this", () => {
    render(<DishCard card={card()} />);
    const reason = screen.getByRole("article").querySelector('[data-part="reason"]')!;
    expect(reason.textContent).toBe("Why this Sweet soy and soft egg, a taste of home.");
  });

  it("shows up to 3 flavour rows that read as words, with their notes", () => {
    const rows = [...card().flavourRows, { label: "Richness", level: 2 as const, note: null }];
    render(<DishCard card={card({ flavourRows: rows })} />);
    const items = within(screen.getByRole("list", { name: "Flavor" })).getAllByRole("listitem");
    expect(items).toHaveLength(3);
    expect(items[0].getAttribute("aria-label")).toBe("Sweet: medium, just right");
    expect(items[1].getAttribute("aria-label")).toBe("Umami: strong");
    expect(items[2].getAttribute("aria-label")).toBe("Salty: mild, bolder than usual");
    expect(items[2].textContent).toContain("bolder than usual");
  });

  it("leaves the flavour block out when there are no rows", () => {
    render(<DishCard card={card({ flavourRows: [] })} />);
    expect(partsOf(screen.getByRole("article"))).not.toContain("flavour");
  });

  it("puts slot content in place of the stubs", () => {
    render(
      <DishCard
        card={card()}
        slots={{
          reason: <span>Filled reason</span>,
          dietTags: <span>Filled tags</span>,
          safetyNotes: <span>Filled notes</span>,
          actions: <span>Filled actions</span>,
          swaps: <span>Filled swaps</span>,
        }}
      />,
    );
    const article = screen.getByRole("article");
    for (const [part, text] of [
      ["reason", "Filled reason"],
      ["diet-tags", "Filled tags"],
      ["safety-notes", "Filled notes"],
      ["actions", "Filled actions"],
      ["swaps", "Filled swaps"],
    ]) {
      expect(article.querySelector(`[data-part="${part}"]`)!.textContent).toBe(text);
    }
  });

  it("renders no diet tag or safety note block until those slots are filled", () => {
    render(<DishCard card={card()} />);
    const parts = partsOf(screen.getByRole("article"));
    expect(parts).not.toContain("diet-tags");
    expect(parts).not.toContain("safety-notes");
  });

  it("puts a menu slot in place of the overflow stub inside the default actions", () => {
    render(<DishCard card={card()} slots={{ menu: <button type="button">Custom menu</button> }} />);
    const actions = screen.getByRole("article").querySelector('[data-part="actions"]') as HTMLElement;
    expect(within(actions).getByRole("button", { name: "Custom menu" })).toBeTruthy();
    expect(within(actions).queryByRole("button", { name: "More for Oyakodon" })).toBeNull();
  });
});

/** What a screen reader reads in `el`: its text without aria-hidden parts, spaces collapsed. */
function spoken(el: Element): string {
  const copy = el.cloneNode(true) as Element;
  copy.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove());
  return (copy.textContent ?? "").replace(/\s+/g, " ").trim();
}

/** What a sighted reader sees in `el`: its text without screen-reader-only parts, spaces collapsed. */
function visible(el: Element): string {
  const copy = el.cloneNode(true) as Element;
  copy.querySelectorAll(".sr-only").forEach((n) => n.remove());
  return (copy.textContent ?? "").replace(/\s+/g, " ").trim();
}

const FLAG_NL = "\u{1F1F3}\u{1F1F1}";
const JP = { name: "Japan", flag: FLAG_JP };
const NL = { name: "Netherlands", flag: FLAG_NL };
const XT = { name: "Testland", flag: null };

const originOf = () => screen.getByRole("article").querySelector('[data-part="origin"]')!;

describe("dish card origin kinds (owner decision 2026-12-20, option B)", () => {
  it("shows a traditional or unlabelled dish exactly as before", () => {
    for (const over of [{}, { originKind: null }, { originKind: "traditional" as const, inspiredBy: [NL] }]) {
      render(<DishCard card={card(over)} />);
      expect(originOf().textContent).toBe(`Origin: ${FLAG_JP} Japan`);
      expect(originOf().children).toHaveLength(2);
      cleanup();
    }
  });

  it.each([
    ["fusion", "Fusion"],
    ["diaspora", "Diaspora"],
    ["modern", "Modern"],
  ] as const)("adds one word for a %s dish on the same line", (kind, word) => {
    render(<DishCard card={card({ originKind: kind, inspiredBy: [NL] })} />);
    expect(visible(originOf())).toBe(`${FLAG_JP} Japan · ${word}`);
    expect(spoken(originOf())).toBe(`Origin: Japan. ${word} dish.`);
  });

  describe("shared dish place line (AC-02-45, revised 2026-12-28: 2 places + \"+N\")", () => {
    const P4 = { name: "Fourthland", flag: null };
    const P5 = { name: "Fifthland", flag: null };
    const P6 = { name: "Sixthland", flag: null };

    /**
     * The "fits on one line" test (interface proposed by the test-writer): the card compares the origin line's
     * scrollWidth with its clientWidth after layout; jsdom has no layout (both 0), so these tests stub the two getters.
     */
    function stubLineWidths(scrollWidth: number, clientWidth: number) {
      const proto = HTMLElement.prototype;
      const sw = Object.getOwnPropertyDescriptor(proto, "scrollWidth");
      const cw = Object.getOwnPropertyDescriptor(proto, "clientWidth");
      Object.defineProperty(proto, "scrollWidth", { configurable: true, get: () => scrollWidth });
      Object.defineProperty(proto, "clientWidth", { configurable: true, get: () => clientWidth });
      return () => {
        if (sw) Object.defineProperty(proto, "scrollWidth", sw);
        if (cw) Object.defineProperty(proto, "clientWidth", cw);
      };
    }

    it("more than 3 places: the first 2 then +N (like Shashlik: +4); the screen reader gets every place", () => {
      const region = { name: "Test Region", flag: null };
      render(<DishCard card={card({ place: region, originKind: "shared", inspiredBy: [JP, NL, XT, P4, P5, P6] })} />);
      expect(visible(originOf())).toBe(`Eaten across ${FLAG_JP} Japan, ${FLAG_NL} Netherlands +4`);
      expect(spoken(originOf())).toBe(
        "Origin: Eaten across Japan, Netherlands, Testland, Fourthland, Fifthland and Sixthland",
      );
      // no lead flag or place of its own: the catalog region never shows on the line
      expect(originOf().textContent).not.toContain("Test Region");
    });

    it("4 places (like the Levant dishes): the first 2 then +2, stored order kept", () => {
      render(<DishCard card={card({ originKind: "shared", inspiredBy: [XT, NL, JP, P4] })} />);
      expect(visible(originOf())).toBe(`Eaten across Testland, ${FLAG_NL} Netherlands +2`);
      expect(spoken(originOf())).toBe("Origin: Eaten across Testland, Netherlands, Japan and Fourthland");
      // Testland has no flag: the map-pin fallback.
      expect(originOf().querySelector("svg")).not.toBeNull();
    });

    it("exactly 3 places that fit on the line: all 3 joined A, B and C", () => {
      const restore = stubLineWidths(200, 300);
      try {
        render(<DishCard card={card({ originKind: "shared", inspiredBy: [JP, NL, XT] })} />);
        expect(visible(originOf())).toBe(`Eaten across ${FLAG_JP} Japan, ${FLAG_NL} Netherlands and Testland`);
        expect(spoken(originOf())).toBe("Origin: Eaten across Japan, Netherlands and Testland");
      } finally {
        restore();
      }
    });

    it("exactly 3 places that do not fit: the first 2 then +1; the screen reader still gets all 3", () => {
      const restore = stubLineWidths(400, 300);
      try {
        render(<DishCard card={card({ originKind: "shared", inspiredBy: [JP, NL, XT] })} />);
        expect(visible(originOf())).toBe(`Eaten across ${FLAG_JP} Japan, ${FLAG_NL} Netherlands +1`);
        expect(spoken(originOf())).toBe("Origin: Eaten across Japan, Netherlands and Testland");
      } finally {
        restore();
      }
    });

    it("exactly 2 places read A and B", () => {
      render(<DishCard card={card({ originKind: "shared", inspiredBy: [JP, NL] })} />);
      expect(visible(originOf())).toBe(`Eaten across ${FLAG_JP} Japan and ${FLAG_NL} Netherlands`);
      expect(spoken(originOf())).toBe("Origin: Eaten across Japan and Netherlands");
    });

    it("the line stays one line: inline content only, truncate class, no wrapping", () => {
      render(<DishCard card={card({ originKind: "shared", inspiredBy: [JP, NL, XT, P4, P5, P6] })} />);
      expect(originOf().querySelectorAll("p, div, ul, ol, li, section, br")).toHaveLength(0);
      expect(originOf().className).toContain("truncate");
    });
  });

  it("shows the card's own place for a shared dish with no places listed", () => {
    render(<DishCard card={card({ originKind: "shared", inspiredBy: [] })} />);
    expect(originOf().textContent).toBe(`Origin: ${FLAG_JP} Japan`);
  });

  it("uses the origin blurb in place of the description when there is one", () => {
    render(<DishCard card={card({ originKind: "fusion", originBlurb: "Born in a port-city diner." })} />);
    const description = screen.getByRole("article").querySelector('[data-part="description"]')!;
    expect(description.textContent).toBe("Born in a port-city diner.");
    cleanup();
    render(<DishCard card={card({ originKind: "fusion", originBlurb: null })} />);
    expect(screen.getByRole("article").querySelector('[data-part="description"]')!.textContent).toBe(
      card().description,
    );
  });

  it("never grows the card: same parts, and the origin line holds only inline text", () => {
    render(<DishCard card={card()} />);
    const before = partsOf(screen.getByRole("article"));
    cleanup();
    for (const over of [
      { originKind: "fusion" as const, inspiredBy: [NL], originStory: "A long story.", originBlurb: "Short." },
      { originKind: "shared" as const, inspiredBy: [JP, NL, XT] },
    ]) {
      render(<DishCard card={card(over)} />);
      expect(partsOf(screen.getByRole("article"))).toEqual(before);
      const blocks = originOf().querySelectorAll("p, div, ul, ol, li, section, br, h1, h2, h3, h4");
      expect(blocks).toHaveLength(0);
      expect(originOf().className).toContain("truncate");
      // The story belongs to the detail sheet, never the card.
      expect(screen.getByRole("article").textContent).not.toContain("A long story.");
      cleanup();
    }
  });
});


/**
 * The tile's picture (issue #285; AC-02-38; DESIGN 4.6 step 1 and fallback order). The model carries the dish's
 * `eatFormat` (catalog `eat_format`, AC-11-42; null until it is published); the tile draws the mapped Fluent Flat icon
 * from /dish-forms/, else (no eat_format yet) the food emoji, else the plate icon. The picture is decorative: the dish
 * name says what it is (`aria-hidden`, empty alt), so the card's accessible name and reading order do not change.
 */
describe("tile picture: dish-form icon from eat_format (#285, AC-02-38, DESIGN 4.6)", () => {
  const tile = () => screen.getByRole("article").querySelector('[data-part="tile"]') as HTMLElement;
  const tileImages = () => [...tile().querySelectorAll("img")];
  const PLATE = `${DISH_FORMS_URL}/${DESIGN_PLATE_ICON}`;

  it.each(Object.entries(DESIGN_EAT_FORMAT_ICONS))("eat_format %s draws %s on the tile", (eatFormat, file) => {
    render(<DishCard card={card({ eatFormat })} />);
    const images = tileImages();
    expect(images, `no <img> in the tile for ${eatFormat}`).toHaveLength(1);
    expect(decodedSrc(images[0])).toContain(`${DISH_FORMS_URL}/${file}`);
  });

  it("the icon wins over the food emoji once eat_format is known", () => {
    render(<DishCard card={card({ eatFormat: "skewer_handheld", emoji: "\u{1F362}" })} />);
    expect(tileImages()).toHaveLength(1);
    expect(decodedSrc(tileImages()[0])).toContain(`${DISH_FORMS_URL}/oden_flat.svg`);
    expect(tile().textContent).not.toContain("\u{1F362}");
  });

  it("keeps the food emoji while eat_format is not published (null), with no icon image", () => {
    render(<DishCard card={card({ eatFormat: null, emoji: "\u{1F35A}" })} />);
    expect(tile().textContent).toContain("\u{1F35A}");
    expect(tileImages()).toHaveLength(0);
  });

  it("falls back to the Fluent plate icon (not a line icon) with neither eat_format nor emoji", () => {
    render(<DishCard card={card({ eatFormat: null, emoji: null })} />);
    expect(tileImages()).toHaveLength(1);
    expect(decodedSrc(tileImages()[0])).toContain(PLATE);
    expect(tile().querySelector("svg")).toBeNull();
  });

  it("a value outside the 14 (e.g. a dessert) takes the plate icon and does not throw", () => {
    for (const eatFormat of ["dessert", "bread_pastry", "__proto__"]) {
      expect(() => render(<DishCard card={card({ eatFormat, emoji: null })} />), eatFormat).not.toThrow();
      expect(tileImages(), eatFormat).toHaveLength(1);
      expect(decodedSrc(tileImages()[0]), eatFormat).toContain(PLATE);
      cleanup();
    }
  });

  it("is decorative: empty alt, hidden from screen readers, and the card is still named by the dish", () => {
    render(<DishCard card={card({ eatFormat: "noodle_soup" })} />);
    const [img] = tileImages();
    expect(img.getAttribute("alt")).toBe("");
    expect(img.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(screen.queryAllByRole("img")).toHaveLength(0);
    expect(screen.getByRole("article", { name: "Oyakodon" })).toBeTruthy();
  });

  it("keeps the tile first and the parts unchanged", () => {
    render(<DishCard card={card({ eatFormat: "rice_plate" })} />);
    expect(partsOf(screen.getByRole("article"))[0]).toBe("tile");
  });
});
