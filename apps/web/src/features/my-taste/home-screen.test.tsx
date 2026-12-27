// @vitest-environment jsdom
/**
 * Issue #288: the Home screen pushed from My Taste (docs/features/05-my-taste.md AC-05-32 to AC-05-36; DESIGN 6.9a;
 * 01 AC-01-05, AC-01-07, AC-01-09; 06 AC-06-12). Copy as written in the ACs (proposed defaults of 05 open question 7).
 * Written before the code (test writer, issue #288).
 *
 * Interface these tests expect from ./home-screen:
 *   <HomeScreen initial={MyTastePlace[]} save={SaveHomes} search?={PlaceSearch} />  (provides its own toasts)
 *   SaveHomes = (input: { homes: string[]; action: "add" | "remove" | "undo" | "reorder" })
 *               => Promise<{ ok: true; homes: string[] } | { ok: false; errorCode?: string }>
 * The homes group is a list named "Your homes"; the place picker is the onboarding one (list "Places", checkbox rows).
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { MyTastePlace } from "./model";
import type { PlaceOption, PlaceSearch } from "../onboarding/home/place-search";
import { HomeScreen } from "./home-screen";

afterEach(cleanup);

const JP: PlaceOption = { iso2: "JP", displayName: "Testland Override", flag: "\u{1F1EF}\u{1F1F5}" };
const MX: PlaceOption = { iso2: "MX", displayName: "Mexico", flag: "\u{1F1F2}\u{1F1FD}" };
const XT: PlaceOption = { iso2: "XT", displayName: "Flagless Testland", flag: null };
const KR: PlaceOption = { iso2: "KR", displayName: "South Korea", flag: "\u{1F1F0}\u{1F1F7}" };
const ALL = [MX, KR, JP, XT];

const search: PlaceSearch = vi.fn(async (q: string) => {
  const t = q.trim().toLowerCase();
  return t === "" ? ALL : ALL.filter((p) => p.displayName.toLowerCase().includes(t));
});

type Input = { homes: string[]; action: "add" | "remove" | "undo" | "reorder" };
type Result = { ok: true; homes: string[] } | { ok: false; errorCode?: string };
type Save = (input: Input) => Promise<Result>;

function okSave() {
  return vi.fn<Save>(async (input) => ({ ok: true, homes: input.homes }));
}
function failSave() {
  return vi.fn<Save>(async () => ({ ok: false, errorCode: "save_failed" }));
}

async function renderScreen(initial: readonly MyTastePlace[], save: ReturnType<typeof okSave> = okSave()) {
  render(<HomeScreen initial={initial} save={save} search={search} />);
  await act(async () => {});
  return save;
}

const homesList = () => screen.getByRole("list", { name: "Your homes" });
const homeNames = () =>
  within(homesList())
    .getAllByRole("listitem")
    .map((li) => li.textContent ?? "");
const order = () => {
  const names = homeNames();
  return [JP, MX, XT, KR]
    .filter((p) => names.some((n) => n.includes(p.displayName)))
    .sort(
      (a, b) =>
        names.findIndex((n) => n.includes(a.displayName)) - names.findIndex((n) => n.includes(b.displayName)),
    )
    .map((p) => p.iso2);
};
const placeRow = async (name: string) =>
  within(await screen.findByRole("list", { name: "Places" })).findByRole("checkbox", { name });
const toastText = () => document.querySelector("[data-toast]")?.textContent ?? null;
const SAVED = "Saved. Your picks update on the next refresh.";
const ERROR = "Couldn't save. Try again.";

describe("Home screen layout (AC-05-32, DESIGN 6.9a)", () => {
  it("has the inline title 'Home', a Back link to My Taste, the homes in stored order and the place picker", async () => {
    await renderScreen([MX, JP]);
    expect(screen.getByRole("heading", { level: 1, name: "Home" })).toBeTruthy();
    expect(screen.getByRole("link", { name: /My Taste|Back/ }).getAttribute("href")).toBe("/my-taste");
    expect(order()).toEqual(["MX", "JP"]);
    expect(homeNames()[0]).toContain(MX.flag);
    expect(screen.getByRole("searchbox", { name: "Search places" })).toBeTruthy();
    // A home's row in the place list shows as selected (AC-05-32).
    expect((await placeRow("Mexico")).getAttribute("aria-checked")).toBe("true");
    expect((await placeRow("South Korea")).getAttribute("aria-checked")).toBe("false");
  });

  it("names and marks come from the places table: a place with no flag gets the location icon (AC-06-12)", async () => {
    await renderScreen([XT]);
    const row = within(homesList()).getByRole("listitem");
    expect(row.textContent).toContain("Flagless Testland");
    expect(row.querySelector("svg")).not.toBeNull();
  });

  it("one home: no Edit button; two or more: Edit (DESIGN 6.9a)", async () => {
    await renderScreen([JP]);
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    cleanup();
    await renderScreen([JP, MX]);
    expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
  });

  it("no home: the onboarding skipped note replaces the list, with the picker under it (AC-05-36, AC-01-09)", async () => {
    await renderScreen([]);
    expect(screen.getByText("No home set, so we won't promise a taste of home.")).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Your homes" })).toBeNull();
    expect(await placeRow("Mexico")).toBeTruthy();
  });
});

describe("add (AC-05-32, AC-05-35)", () => {
  it("tapping a place that is not a home adds it as the last home, saves at once and confirms", async () => {
    const save = await renderScreen([MX, JP]);
    await act(async () => fireEvent.click(await placeRow("South Korea")));
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith({ homes: ["MX", "JP", "KR"], action: "add" });
    expect(order()).toEqual(["MX", "JP", "KR"]);
    expect(toastText()).toContain(SAVED);
  });

  it("from no home, adding one replaces the note with the list", async () => {
    const save = await renderScreen([]);
    await act(async () => fireEvent.click(await placeRow("Mexico")));
    expect(save).toHaveBeenCalledWith({ homes: ["MX"], action: "add" });
    expect(order()).toEqual(["MX"]);
    expect(screen.queryByText("No home set, so we won't promise a taste of home.")).toBeNull();
  });
});

describe("remove and Undo (AC-05-33)", () => {
  it("tapping a home's selected row in the place list removes it at once, with no confirmation, and Undo puts it back at its old position", async () => {
    const save = await renderScreen([MX, JP, XT]);
    await act(async () => fireEvent.click(await placeRow("Testland Override")));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(save).toHaveBeenLastCalledWith({ homes: ["MX", "XT"], action: "remove" });
    expect(order()).toEqual(["MX", "XT"]);
    expect(toastText()).toContain("Removed Testland Override.");
    expect(toastText()).not.toContain(SAVED);

    await act(async () =>
      fireEvent.click(within(document.querySelector("[data-toast]") as HTMLElement).getByRole("button", { name: "Undo" })),
    );
    expect(save).toHaveBeenLastCalledWith({ homes: ["MX", "JP", "XT"], action: "undo" });
    expect(order()).toEqual(["MX", "JP", "XT"]);
  });

  it("Edit mode: the leading 'Remove {place}' control removes the home", async () => {
    const save = await renderScreen([MX, JP]);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Remove Mexico" })));
    expect(save).toHaveBeenLastCalledWith({ homes: ["JP"], action: "remove" });
    expect(order()).toEqual(["JP"]);
    expect(toastText()).toContain("Removed Mexico.");
  });

  it("removing the last home is allowed, with no confirmation; the note shows (AC-05-33, AC-05-36)", async () => {
    const save = await renderScreen([JP]);
    await act(async () => fireEvent.click(await placeRow("Testland Override")));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(save).toHaveBeenLastCalledWith({ homes: [], action: "remove" });
    expect(screen.getByText("No home set, so we won't promise a taste of home.")).toBeTruthy();
    expect(toastText()).toContain("Removed Testland Override.");
  });
});

describe("reorder without drag (AC-05-34, DESIGN 6.9a)", () => {
  it("'Reorder {place}' opens Move up / Move down; the first row has no Move up; a move saves the new order and is announced", async () => {
    const save = await renderScreen([MX, JP, XT]);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    fireEvent.click(screen.getByRole("button", { name: "Reorder Mexico" }));
    expect(screen.queryByRole("menuitem", { name: "Move up" })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "Move down" })).toBeTruthy();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });

    fireEvent.click(screen.getByRole("button", { name: "Reorder Flagless Testland" }));
    expect(screen.queryByRole("menuitem", { name: "Move down" })).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: "Move up" })));
    expect(save).toHaveBeenLastCalledWith({ homes: ["MX", "XT", "JP"], action: "reorder" });
    expect(order()).toEqual(["MX", "XT", "JP"]);
    // A visually hidden polite live region names the move.
    const live = [...document.querySelectorAll('[aria-live="polite"]')].map((el) => el.textContent ?? "");
    expect(live.some((t) => t.includes("Flagless Testland moved to position 2"))).toBe(true);
    expect(toastText()).toContain(SAVED);
  });
});

describe("failed save (AC-05-35)", () => {
  it.each([
    ["add", async () => fireEvent.click(await placeRow("South Korea"))],
    ["remove", async () => fireEvent.click(await placeRow("Mexico"))],
  ])("%s: the list returns to its stored state and 'Couldn't save. Try again.' shows under it", async (_what, act_) => {
    await renderScreen([MX, JP], failSave());
    await act(act_);
    expect(order()).toEqual(["MX", "JP"]);
    const error = screen.getByText(ERROR);
    expect(homesList().compareDocumentPosition(error) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(toastText() ?? "").not.toContain(SAVED);
    expect(toastText() ?? "").not.toContain("Removed");
    expect((await placeRow("Mexico")).getAttribute("aria-checked")).toBe("true");
    expect((await placeRow("South Korea")).getAttribute("aria-checked")).toBe("false");
  });

  it("a save that throws (network) is treated the same", async () => {
    const save = vi.fn(async () => {
      throw new Error("offline");
    });
    render(<HomeScreen initial={[MX]} save={save} search={search} />);
    await act(async () => {});
    await act(async () => fireEvent.click(await placeRow("Testland Override")));
    expect(order()).toEqual(["MX"]);
    expect(screen.getByText(ERROR)).toBeTruthy();
  });
});
