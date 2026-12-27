// @vitest-environment jsdom
/**
 * Issue #226 (AC-06-05; DESIGN 5.14 "New stamp", 7 motion 10 `stamp-in`): a new stamp's accent ring draws around it
 * while its flag fades in, once. The motion is marked `data-motion="stamp-in"` on the ring (the hook shared with
 * e2e/stamped-line.spec.ts, which checks its timing, tokens and the Reduce Motion fallback in a real browser).
 * Older stamps do not move. The stamp's spoken label stays "{dish}, {place}, eaten n times" (DESIGN 8).
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "../../ui";

import { FoodPassportSection } from "./food-passport-section";
import type { StampView } from "./model";
import { PassportScreen } from "./passport-screen";

afterEach(cleanup);

const JP = { name: "Testland Override", flag: "\u{1F1EF}\u{1F1F5}" };
const stamp = (i: number, isNew = false): StampView => ({
  dishId: `D${i}/ref`,
  name: `Dish ${i}`,
  place: JP,
  count: 1,
  ...(isNew ? { isNew: true } : {}),
});

function renderGrid(stamps: StampView[]) {
  Object.defineProperty(navigator, "vibrate", { value: vi.fn(() => true), configurable: true });
  render(<FoodPassportSection view={{ nDishes: stamps.length, nPlaces: 1, recent: stamps, groups: [] }} />);
  return within(screen.getByRole("list", { name: "Recent stamps" })).getAllByRole("listitem");
}

describe("stamp-in: the new stamp's ring draws on (AC-06-05, DESIGN 5.14, 7 motion 10)", () => {
  it("the new stamp has one accent ring marked as the `stamp-in` draw-on; older stamps have none", () => {
    const items = renderGrid([stamp(0, true), stamp(1), stamp(2)]);
    const rings = items[0].querySelectorAll('[data-motion="stamp-in"]');
    expect(rings, "the new stamp has no ring marked `stamp-in`").toHaveLength(1);
    const ring = rings[0];
    // The ring is the accent (a bordered circle or an svg stroke in --color-accent) and decorative.
    const accent = (el: Element) =>
      /\baccent\b|-accent\b/.test(el.getAttribute("class") ?? "") || /accent/.test(el.getAttribute("stroke") ?? "");
    expect(accent(ring) || [...ring.querySelectorAll("*")].some(accent), "the `stamp-in` ring is not the accent").toBe(
      true,
    );
    expect(ring.closest('[aria-hidden="true"], [role="img"]')).toBeTruthy();
    // The flag still fades in (issue 219) and the spoken label is unchanged.
    expect(items[0].getAttribute("data-new")).toBe("true");
    expect(within(items[0]).getByRole("img", { name: "Dish 0, Testland Override, eaten once" })).toBeTruthy();
    for (const older of items.slice(1)) expect(older.querySelector('[data-motion="stamp-in"]')).toBeNull();
  });

  it("no new stamp: no ring draws", () => {
    renderGrid([stamp(0), stamp(1)]);
    expect(document.querySelector('[data-motion="stamp-in"]')).toBeNull();
  });
});

/**
 * Owner answer #226 Q2 (AC-06-05): the first visit to either My Taste or Passport marks a new stamp seen, so the ring
 * can play on the full Passport too. Which stamp is new is the server's call (e2e/stamped-line.spec.ts checks the
 * visit order); here the screen must draw the ring once for a stamp the server marks new, and none otherwise.
 */
describe("stamp-in on the full Passport screen (AC-06-05)", () => {
  function renderPassport(stamps: StampView[]) {
    Object.defineProperty(navigator, "vibrate", { value: vi.fn(() => true), configurable: true });
    const group = { key: "place:JP", title: JP.name, flag: JP.flag, stamps };
    render(
      <ToastProvider>
        <PassportScreen view={{ nDishes: stamps.length, nPlaces: 1, recent: stamps, groups: [group], wantToTry: [] }} />
      </ToastProvider>,
    );
  }

  it("a new stamp draws one accent ring, on that stamp only", () => {
    renderPassport([stamp(0, true), stamp(1, false)]);
    const rings = document.querySelectorAll('[data-motion="stamp-in"]');
    expect(rings, "the Passport screen draws no ring (or more than one) for one new stamp").toHaveLength(1);
    const cell = rings[0].closest("li");
    expect(cell?.getAttribute("data-new")).toBe("true");
    expect(within(cell!).getByRole("img", { name: "Dish 0, Testland Override, eaten once" })).toBeTruthy();
  });

  it("no new stamp: no ring draws", () => {
    renderPassport([stamp(0, false), stamp(1, false)]);
    expect(document.querySelector('[data-motion="stamp-in"]')).toBeNull();
  });
});
