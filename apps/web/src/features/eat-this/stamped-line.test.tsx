// @vitest-environment jsdom
/**
 * Issue #226: the Today card's "Stamped · {place}" line and the Eat this checkmark draw-on.
 * - AC-02-35 / DESIGN 5.7 item 8: once Eat this is saved (not while saving), a footnote line "{stamp mark} Stamped ·
 *   {place mark} {place}" shows under the card's actions for the rest of the local day, also after a reload (a dish
 *   eaten earlier today); Undo (AC-02-24) removes it; a failed save (AC-02-25) shows none.
 * - AC-06-12: place mark and name come from the places table the card was given, never from a string in the code;
 *   a place the table gives no flag gets the neutral map-pin mark; a dish with no place shows its region (AC-06-11).
 * - DESIGN 5.2 / 7 motion 9 `confirm`: the checkmark draws on only when the done state appears after a tap; a dish
 *   eaten earlier today shows it complete. The motion is marked `data-motion="confirm"` (the hook the e2e test and
 *   this test share; its timing, tokens and Reduce Motion fallback are checked in e2e/stamped-line.spec.ts).
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { TodayPickView } from "../../server/today/picks";
import { ToastProvider } from "../../ui";
import { hideTabBadge } from "../../lib/tab-badge";
import type { TodayPlace } from "../today/card-model";
import { TodayCard } from "../today/TodayCard";

import type { EatThisApi, EatThisResponse } from "./api";
import { EatThisProvider } from "./eat-this-state";

// Made-up display names, so a hard-coded or ISO-derived name cannot pass (AC-06-12).
const FLAG_JP = "\u{1F1EF}\u{1F1F5}";
const PLACES: readonly TodayPlace[] = [
  { iso2: "JP", displayName: "Testland Override", flag: FLAG_JP },
  { iso2: "XT", displayName: "Flagless Testland", flag: null },
];
const DOT = "\u00b7";
const MEAL_ID = "00000000-0000-4000-b000-000000000226";

const pick = (countryCode: string | null, region = "East Asia"): TodayPickView => ({
  slot: 1,
  segment: "cook",
  tag: null,
  isHomePick: false,
  dietaryRules: [],
  notes: [],
  dish: {
    dishId: "EA-T-226/ref",
    name: "Stamp Noodles",
    variantLabel: null,
    countryCode,
    region,
    mealRole: "main",
    makeTimeMin: null,
    homeMakeDifficulty: null,
    eatOutUs: null,
    hiddenIngredientRisks: null,
  },
});

// The eat answer carries no place: the line must take the place from the card's places-table data.
const saved = (dishId: string): EatThisResponse => ({
  mealLogId: MEAL_ID,
  dishId,
  newStamp: true,
  firstStamp: false,
  firstForPlace: false,
  place: null,
  levelUp: null,
});

/** An api whose eat answers when the test releases it; `eatenToday` dishes come back from today's meals. */
function deferredApi(eatenToday: readonly string[] = [], fail = false) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const undone: string[] = [];
  const api: EatThisApi = {
    async eat(request) {
      await gate;
      if (fail) throw new Error("offline");
      return saved(request.dishId);
    },
    async undo(mealLogId) {
      undone.push(mealLogId);
    },
    async todaysMeals() {
      return eatenToday.map((dishId) => ({ dishId, mealLogId: MEAL_ID }));
    },
  };
  return { api, release, undone };
}

// Why this (issue #83) asks POST /api/reasons; nothing leaves the test.
beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ reasons: [] }), { status: 200 })),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  hideTabBadge("my-taste");
});

async function renderCard(p: TodayPickView, api: EatThisApi) {
  render(
    <ToastProvider>
      <EatThisProvider api={api}>
        <TodayCard pick={p} places={PLACES} />
      </EatThisProvider>
    </ToastProvider>,
  );
  await act(async () => {});
  return screen.getByRole("article");
}

/** What a screen reader reads from an element: its text without the aria-hidden parts, whitespace collapsed. */
function spoken(el: Element): string {
  const copy = el.cloneNode(true) as Element;
  for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) hidden.remove();
  return (copy.textContent ?? "").replace(/\s+/g, " ").trim();
}

/** The smallest elements in `root` whose spoken text starts with "Stamped" (the line, if any). */
function stampedLines(root: Element): Element[] {
  const hits = [...root.querySelectorAll("*")].filter((el) => /^Stamped\b/.test(spoken(el)));
  return hits.filter((el) => !hits.some((other) => other !== el && el.contains(other)));
}

const eatButton = (card: HTMLElement) => within(card).getByRole("button", { name: /^(Eat this|Eating this)$/ });

describe("Stamped line on the Today card (AC-02-35, DESIGN 5.7 item 8)", () => {
  it("shows no line while saving, then 'Stamped · {place}' with the places-table name and flag under the actions", async () => {
    const { api, release } = deferredApi();
    const card = await renderCard(pick("JP"), api);
    expect(stampedLines(card)).toHaveLength(0);

    await act(async () => void fireEvent.click(eatButton(card)));
    // Saving: disabled "Eating this", no line yet (a stamp shows only once it is saved).
    expect(within(card).getByRole("button", { name: "Eating this" }).getAttribute("data-state")).toBeNull();
    expect(stampedLines(card)).toHaveLength(0);

    await act(async () => release());
    const lines = stampedLines(card);
    expect(lines, "no 'Stamped' line after a saved Eat this").toHaveLength(1);
    const line = lines[0];
    // Exact DESIGN wording; the place name is the places-table display name the card was given (AC-06-12).
    expect(spoken(line)).toBe(`Stamped ${DOT} Testland Override`);
    // Place mark: the table's flag, decorative (the name follows in text).
    expect(line.textContent).toContain(FLAG_JP);
    const marks = [...line.querySelectorAll('[aria-hidden="true"]')];
    expect(marks.some((m) => m.textContent?.includes(FLAG_JP))).toBe(true);
    // Stamp mark: a decorative accent-ringed circle before "Stamped" (DESIGN 5.7 item 8).
    const stampMark = marks.find((m) => /\baccent\b|-accent\b/.test(m.getAttribute("class") ?? ""));
    expect(stampMark, "no aria-hidden accent stamp mark in the line").toBeTruthy();
    // Under the actions: after the Eat this button in reading order.
    const button = within(card).getByRole("button", { name: "Eating this" });
    expect(button.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(button.contains(line)).toBe(false);
  });

  it("a place the table gives no flag: the neutral map-pin mark and the table's name (AC-06-12)", async () => {
    const { api, release } = deferredApi();
    const card = await renderCard(pick("XT"), api);
    await act(async () => void fireEvent.click(eatButton(card)));
    await act(async () => release());
    const [line] = stampedLines(card);
    expect(line, "no 'Stamped' line after a saved Eat this").toBeTruthy();
    expect(spoken(line)).toBe(`Stamped ${DOT} Flagless Testland`);
    expect(line.querySelector('[aria-hidden="true"] svg, svg[aria-hidden="true"]')).not.toBeNull();
  });

  it("a dish with no place: the line names its cuisine region (AC-06-11)", async () => {
    const { api, release } = deferredApi();
    const card = await renderCard(pick(null, "West Testafrica"), api);
    await act(async () => void fireEvent.click(eatButton(card)));
    await act(async () => release());
    const [line] = stampedLines(card);
    expect(line, "no 'Stamped' line after a saved Eat this").toBeTruthy();
    expect(spoken(line)).toBe(`Stamped ${DOT} West Testafrica`);
  });

  it("Undo on the toast removes the line (AC-02-24, product rule 4)", async () => {
    const { api, release, undone } = deferredApi();
    const card = await renderCard(pick("JP"), api);
    await act(async () => void fireEvent.click(eatButton(card)));
    await act(async () => release());
    expect(stampedLines(card), "no 'Stamped' line after a saved Eat this").toHaveLength(1);

    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Undo" })));
    expect(undone).toEqual([MEAL_ID]);
    expect(within(card).getByRole("button", { name: "Eat this" })).toBeTruthy();
    expect(stampedLines(card)).toHaveLength(0);
  });

  it("a failed save shows no line (AC-02-25)", async () => {
    const { api, release } = deferredApi([], true);
    const card = await renderCard(pick("JP"), api);
    await act(async () => void fireEvent.click(eatButton(card)));
    await act(async () => release());
    expect(within(card).getByRole("button", { name: "Eat this" })).toBeTruthy();
    expect(stampedLines(card)).toHaveLength(0);
  });

  it("a dish eaten earlier today shows the line at once, also after a reload (AC-02-35)", async () => {
    const { api } = deferredApi(["EA-T-226/ref"]);
    const card = await renderCard(pick("JP"), api);
    const lines = stampedLines(card);
    expect(lines, "no 'Stamped' line for a dish eaten earlier today").toHaveLength(1);
    expect(spoken(lines[0])).toBe(`Stamped ${DOT} Testland Override`);
  });
});

/** True when the element makes its content a live region (announced on change). */
function isLive(el: Element): boolean {
  const live = el.getAttribute("aria-live");
  const role = el.getAttribute("role") ?? "";
  return (live !== null && live !== "off") || /\b(status|alert|log|marquee|timer)\b/.test(role);
}

describe("Stamped line causes no duplicate announcement (AC-02-35, AC-02-23; owner answer #226 Q1)", () => {
  it.each([
    ["JP", "a flag"],
    ["XT", "the map-pin mark"],
  ])("place %s (%s): the line is plain text, not a live region; its marks are aria-hidden; the toast announces the stamp once", async (iso2) => {
    const { api, release } = deferredApi();
    const card = await renderCard(pick(iso2), api);
    await act(async () => void fireEvent.click(eatButton(card)));
    await act(async () => release());
    const lines = stampedLines(card);
    expect(lines, "no 'Stamped' line after a saved Eat this").toHaveLength(1);
    const line = lines[0];

    // Not a live region: neither the line, anything inside it, nor any ancestor up to the document.
    for (let el: Element | null = line; el; el = el.parentElement) {
      expect(isLive(el), `the Stamped line sits in a live region (<${el.tagName.toLowerCase()}>)`).toBe(false);
    }
    expect([...line.querySelectorAll("*")].filter(isLive), "a live region inside the Stamped line").toHaveLength(0);

    // Every mark is decorative: what is read is only "Stamped · {place}".
    for (const svg of line.querySelectorAll("svg")) {
      expect(svg.closest('[aria-hidden="true"]'), "a mark svg in the Stamped line is not aria-hidden").toBeTruthy();
    }
    if (iso2 === "JP") {
      const flagHolder = [...line.querySelectorAll("*")].find((el) =>
        [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.includes(FLAG_JP)),
      );
      expect(flagHolder?.closest('[aria-hidden="true"]'), "the flag in the Stamped line is not aria-hidden").toBeTruthy();
    }
    const stampMark = [...line.querySelectorAll('[aria-hidden="true"]')].find((m) =>
      /\baccent\b|-accent\b/.test(m.getAttribute("class") ?? ""),
    );
    expect(stampMark, "no aria-hidden accent stamp mark in the line").toBeTruthy();

    // The stamp is announced once, by the toast (role="status", AC-02-23), outside the card.
    const announcing = [...document.querySelectorAll("*")].filter((el) => isLive(el) && /Stamped/.test(spoken(el)));
    const outermost = announcing.filter((el) => !announcing.some((o) => o !== el && o.contains(el)));
    expect(outermost, "the stamp is not announced exactly once").toHaveLength(1);
    expect(spoken(outermost[0])).toContain("Stamped! Stamp Noodles added to your Passport.");
    expect(card.contains(outermost[0])).toBe(false);
  });
});

describe("Eat this checkmark draw-on (DESIGN 5.2, 7 motion 9 `confirm`; AC-02-35)", () => {
  it("draws on only when the done state appears after a tap", async () => {
    const { api, release } = deferredApi();
    const card = await renderCard(pick("JP"), api);
    await act(async () => void fireEvent.click(eatButton(card)));
    // Saving: no check yet.
    expect(card.querySelector('[data-motion="confirm"]')).toBeNull();

    await act(async () => release());
    const button = within(card).getByRole("button", { name: "Eating this" });
    expect(button.getAttribute("data-state")).toBe("done");
    const check = button.querySelector('[data-motion="confirm"]');
    expect(check, "the fresh done state's checkmark is not marked as the `confirm` draw-on").not.toBeNull();
    // The motion is on the checkmark itself (an svg, or the wrapper holding it), and stays decorative.
    expect(check!.tagName.toLowerCase() === "svg" || check!.querySelector("svg") !== null).toBe(true);
    expect(check!.closest('[aria-hidden="true"]') ?? check!.querySelector('svg[aria-hidden="true"]')).toBeTruthy();
    // The button's spoken name stays the label.
    expect(spoken(button)).toBe("Eating this");
  });

  it("a dish eaten earlier today shows the check complete, with no draw-on", async () => {
    const { api } = deferredApi(["EA-T-226/ref"]);
    const card = await renderCard(pick("JP"), api);
    const button = within(card).getByRole("button", { name: "Eating this" });
    expect(button.getAttribute("data-state")).toBe("done");
    expect(button.querySelector("svg")).not.toBeNull();
    expect(card.querySelector('[data-motion="confirm"]')).toBeNull();
  });
});
