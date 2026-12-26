// @vitest-environment jsdom
/**
 * The wide image tile on the Today card (issue #285, which takes over #233's icon half: coordinator decision
 * 2026-12-25). AC-02-38: "On the Today card the tile spans the card width (DESIGN 4.6, 5.7), and the place mark stays
 * with its place name in the origin line." DESIGN 4.6 "Tile sizes": on the Today card a wide tile, full card width,
 * `--spacing-tile-lg` high; DESIGN 5.7 item 1: the wide tile (radius control), then (gap 12) the origin line under
 * it. Other surfaces keep their tile (list rows `tile-sm`, Swipe card and detail per their own rows). The picture is
 * the dish-form icon (DESIGN 4.6 step 1), decorative (`aria-hidden`), 55 % of the tile's shorter side (measured in
 * e2e/today.spec.ts). Tokens only: no hard-coded colour or size on the tile.
 *
 * The Today cards are rendered through the real TodayScreen (as in today-screen.test.tsx), so the test does not
 * depend on how TodayCard asks DishCard for the wide layout.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { decodedSrc, DESIGN_EAT_FORMAT_ICONS, DESIGN_PLATE_ICON, DISH_FORMS_URL } from "../../../tests/dish-forms/design-table";
import type { TodayPickView, TodayPicksRequest, TodayPicksResult } from "../../server/today/picks";
import { DishCard, type DishCardModel } from "../dish-card/dish-card";

import type { TodayPlace } from "./card-model";
import { TodayScreen } from "./today-screen";

afterEach(cleanup);

const FLAG_JP = "\u{1F1EF}\u{1F1F5}";
const PLACES: readonly TodayPlace[] = [{ iso2: "JP", displayName: "Japan", flag: FLAG_JP }];

const pick = (slot: number, name: string, eatFormat: string | null): TodayPickView =>
  ({
    slot,
    segment: slot <= 3 ? "cook" : "eat",
    tag: null,
    isHomePick: false,
    dietaryRules: [],
    notes: [],
    dish: {
      dishId: `d${slot}`,
      name,
      variantLabel: null,
      countryCode: "JP",
      region: "East Asia",
      mealRole: "main",
      makeTimeMin: null,
      homeMakeDifficulty: null,
      eatOutUs: null,
      hiddenIngredientRisks: null,
      eatFormat,
    },
  }) as TodayPickView;

const result = (picks: TodayPickView[]): TodayPicksResult => ({
  sessionId: "s1",
  hunger: "hungry",
  mode: "cook",
  isRefresh: false,
  picks,
  home: { status: "no_home", note: null, slot: null },
  complete: picks.length === 6,
  partial: picks.length < 6,
  empty: picks.length === 0,
  engineVersion: "test",
  latencyMs: 5,
});

// Eat this reads today's meals and Why this asks /api/reasons; answer both so no request leaves the test.
const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(async (input) =>
  String(input).startsWith("/api/eat-this")
    ? new Response(JSON.stringify({ meals: [] }), { status: 200 })
    : new Response(JSON.stringify({}), { status: 200 }),
);
beforeEach(() => {
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

// A weekday before 19:00, so the Cook at home segment (slots 1-3) is shown (AC-02-09).
const FRIDAY_EVENING = () => new Date(2026, 11, 18, 18, 30);

/** Renders Today, taps Show my picks and answers with `picks`; returns the Today cards (articles). */
async function todayCards(picks: TodayPickView[]): Promise<HTMLElement[]> {
  let resolve!: (r: TodayPicksResult) => void;
  const load = vi.fn<(request: TodayPicksRequest) => Promise<TodayPicksResult>>(
    () => new Promise<TodayPicksResult>((r) => (resolve = r)),
  );
  render(<TodayScreen places={PLACES} loadPicks={load} now={FRIDAY_EVENING} />);
  fireEvent.click(screen.getByRole("button", { name: "Show my picks" }));
  await act(async () => resolve(result(picks)));
  return screen.getAllByRole("article");
}

const COOK = (formats: (string | null)[]) => formats.map((f, i) => pick(i + 1, `Dish ${i + 1}`, f));
const tileOf = (card: HTMLElement) => card.querySelector('[data-part="tile"]') as HTMLElement;
const classes = (el: Element) => (el.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);

describe("Today card: the wide tile (#285, AC-02-38, DESIGN 4.6 tile sizes, 5.7 item 1)", () => {
  it("spans the card width, is --spacing-tile-lg high and has the control radius, on every Today card", async () => {
    const cards = await todayCards(COOK(["noodle_soup", "rice_plate", "salad"]));
    expect(cards).toHaveLength(3);
    for (const card of cards) {
      const c = classes(tileOf(card));
      expect(c, "wide tile: full width").toContain("w-full");
      expect(c, "wide tile: --spacing-tile-lg high").toContain("h-tile-lg");
      expect(c).toContain("rounded-control");
      expect(c, "no longer the 64 px square").not.toContain("size-tile-md");
    }
  });

  it("puts the origin line under the tile, not beside it, and keeps the parts in AC-02-14 order", async () => {
    const [card] = await todayCards(COOK(["noodle_soup"]));
    const tile = tileOf(card);
    const origin = card.querySelector('[data-part="origin"]') as HTMLElement;
    const row = tile.parentElement!;
    const sideBySide = row.contains(origin) && classes(row).includes("flex") && !classes(row).includes("flex-col");
    expect(sideBySide, "the origin line still sits beside the tile in one flex row").toBe(false);
    const parts = [...card.querySelectorAll("[data-part]")].map((el) => el.getAttribute("data-part"));
    expect(parts.slice(0, 2)).toEqual(["tile", "origin"]);
  });

  it("draws the dish-form icon of the pick's eat_format in the wide tile", async () => {
    const formats = ["skewer_handheld", "shared_pot", "porridge"];
    const cards = await todayCards(COOK(formats));
    cards.forEach((card, i) => {
      const imgs = tileOf(card).querySelectorAll("img");
      expect(imgs, `no icon in the wide tile for ${formats[i]}`).toHaveLength(1);
      expect(decodedSrc(imgs[0])).toContain(`${DISH_FORMS_URL}/${DESIGN_EAT_FORMAT_ICONS[formats[i]]}`);
    });
  });

  it("falls back to the plate icon when the pick has no eat_format", async () => {
    const [card] = await todayCards(COOK([null]));
    const imgs = tileOf(card).querySelectorAll("img");
    expect(imgs, "no plate icon in the wide tile").toHaveLength(1);
    expect(decodedSrc(imgs[0])).toContain(`${DISH_FORMS_URL}/${DESIGN_PLATE_ICON}`);
  });

  it("is decorative: hidden from screen readers, empty alt; the card is read by its dish name and origin line", async () => {
    const [card] = await todayCards(COOK(["dumpling_bun"]));
    const tile = tileOf(card);
    expect(tile.getAttribute("aria-hidden")).toBe("true");
    const img = tile.querySelector("img");
    expect(img, "no icon in the wide tile").not.toBeNull();
    expect(img!.getAttribute("alt")).toBe("");
    expect(within(card).queryAllByRole("img")).toHaveLength(0);
    expect(screen.getByRole("article", { name: "Dish 1" })).toBe(card);
    expect(card.querySelector('[data-part="origin"]')!.textContent).toContain("Japan");
  });

  it("never draws the flag on the tile: the place mark stays with its name in the origin line (AC-06-12)", async () => {
    const [card] = await todayCards(COOK(["rice_roll"]));
    expect(tileOf(card).textContent).not.toContain(FLAG_JP);
    expect(card.querySelector('[data-part="origin"]')!.textContent).toContain(FLAG_JP);
  });

  it("uses tokens only: the region hue is the one inline number; size, colour and radius come from tokens", async () => {
    const [card] = await todayCards(COOK(["pancake"]));
    const tile = tileOf(card);
    const style = tile.getAttribute("style") ?? "";
    expect(style).toMatch(/--tile-hue:\s*\d+/);
    expect(style).toContain("var(--tile-saturation)");
    expect(style).toContain("var(--tile-lightness)");
    expect(style, "no px, hex or rgb on the tile").not.toMatch(/\d\s*px|#[0-9a-f]{3,8}\b|rgba?\(/i);
    // No arbitrary pixel or colour values in the tile's or the icon's classes (DESIGN 4: every size is a token).
    for (const el of [tile, ...tile.querySelectorAll("*")]) {
      for (const c of classes(el)) expect(c, `hard-coded value in class "${c}"`).not.toMatch(/\[[^\]]*(\d+px|#[0-9a-f]{3,8}|rgb)/i);
    }
  });
});

describe("other surfaces keep their tile (DESIGN 4.6 tile sizes)", () => {
  it("DishCard without the Today layout (Swipe, detail sheet, Passport, lists) still draws the leading tile-md square", () => {
    const card: DishCardModel = {
      name: "Oyakodon",
      nativeName: null,
      description: "",
      emoji: null,
      tileHue: 30,
      place: { name: "Japan", flag: FLAG_JP },
      tag: null,
      meta: null,
      reason: "",
      flavourRows: [],
    };
    render(<DishCard card={card} />);
    const c = classes(screen.getByRole("article").querySelector('[data-part="tile"]')!);
    expect(c).toContain("size-tile-md");
    expect(c).not.toContain("w-full");
  });
});
