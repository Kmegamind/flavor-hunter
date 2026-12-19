// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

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
    const items = within(screen.getByRole("list", { name: "Flavour" })).getAllByRole("listitem");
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
