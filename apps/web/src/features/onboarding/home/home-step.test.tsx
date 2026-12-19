// @vitest-environment jsdom
/**
 * Issue #55, onboarding step 1 "Where's home?" (feature 01, DESIGN 6.2): place search by name and alternative names
 * with flag + name rows (AC-01-05), names exactly as the `places` table gives them (AC-01-06, AC-06-12), several
 * homes kept in a removable "Selected" section (AC-01-07), the optional first name (AC-01-08), and Continue only
 * with a place chosen (AC-01-09).
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_ANSWERS, type OnboardingAnswers } from "../flow/answers";
import { HomeStep, homeStepCanContinue } from "./home-step";
import type { PlaceOption, PlaceSearch } from "./place-search";

afterEach(cleanup);

// What GET /api/search/places would return; the names are the `places` table's display names.
const KR: PlaceOption = { iso2: "KR", displayName: "South Korea", flag: "\u{1F1F0}\u{1F1F7}" };
const JP: PlaceOption = { iso2: "JP", displayName: "Japan", flag: "\u{1F1EF}\u{1F1F5}" };
// A made-up place the table gives no flag, with a comma in its name.
const XT: PlaceOption = { iso2: "XT", displayName: "Testland, North", flag: null };
const MX: PlaceOption = { iso2: "MX", displayName: "Mexico", flag: "\u{1F1F2}\u{1F1FD}" };
const ALL = [JP, XT, MX, KR];

/** A fake place search: empty text lists every place, "korea" finds South Korea by its alternative name. */
function fakeSearch(): PlaceSearch & { calls: string[] } {
  const calls: string[] = [];
  const search = vi.fn(async (q: string) => {
    calls.push(q);
    const t = q.trim().toLowerCase();
    if (t === "") return ALL;
    if (t === "korea") return [KR];
    return ALL.filter((p) => p.displayName.toLowerCase().includes(t));
  });
  return Object.assign(search, { calls });
}

function Harness({ initial = DEFAULT_ANSWERS, search }: { initial?: OnboardingAnswers; search: PlaceSearch }) {
  const [answers, setAnswers] = useState(initial);
  return (
    <>
      <HomeStep answers={answers} onChange={(p) => setAnswers((a) => ({ ...a, ...p }))} search={search} />
      <output data-testid="homes">{answers.homes.join(",")}</output>
      <output data-testid="name">{answers.displayName}</output>
    </>
  );
}

const placeList = () => screen.getByRole("list", { name: "Places" });
const findInPlaces = async (name: string) =>
  within(await screen.findByRole("list", { name: "Places" })).findByRole("checkbox", { name });
const homes = () => screen.getByTestId("homes").textContent;

describe("HomeStep", () => {
  it("lists every place as place mark + name, with the table's names (AC-01-05, AC-01-06, AC-06-12)", async () => {
    render(<Harness search={fakeSearch()} />);
    // DESIGN 5 place marks: the table's flag, or the location icon when the table gives none.
    const row = await findInPlaces("Japan");
    expect(row.textContent).toContain(JP.flag);
    const noFlag = within(placeList()).getByRole("checkbox", { name: "Testland, North" });
    expect(noFlag.querySelector("svg")).toBeTruthy();
    expect(within(placeList()).getByRole("checkbox", { name: "Mexico" }).textContent).toContain(MX.flag);
    expect(within(placeList()).getByRole("checkbox", { name: "Testland, North" })).toBeTruthy();
    expect(within(placeList()).getAllByRole("checkbox")).toHaveLength(4);
  });

  it("typing filters the list through the place search, so 'Korea' finds South Korea (AC-01-05)", async () => {
    const search = fakeSearch();
    render(<Harness search={search} />);
    await findInPlaces("Mexico");
    fireEvent.change(screen.getByRole("searchbox", { name: "Search places" }), { target: { value: "Korea" } });
    await waitFor(() => expect(within(placeList()).getAllByRole("checkbox")).toHaveLength(1));
    expect(within(placeList()).getByRole("checkbox", { name: "South Korea" })).toBeTruthy();
    expect(search.calls).toContain("Korea");
  });

  it("says so when nothing matches", async () => {
    render(<Harness search={fakeSearch()} />);
    await findInPlaces("Mexico");
    fireEvent.change(screen.getByRole("searchbox", { name: "Search places" }), { target: { value: "Atlantis" } });
    expect(await screen.findByText("No places match “Atlantis”.")).toBeTruthy();
  });

  it("keeps two or more homes in order, listed under Selected, each removable (AC-01-07)", async () => {
    render(<Harness search={fakeSearch()} />);
    fireEvent.click(await findInPlaces("Japan"));
    fireEvent.click(within(placeList()).getByRole("checkbox", { name: "Mexico" }));
    expect(homes()).toBe("JP,MX");
    expect(within(placeList()).getByRole("checkbox", { name: "Japan" }).getAttribute("aria-checked")).toBe("true");

    const selected = screen.getByRole("list", { name: "Selected" });
    expect(within(selected).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      expect.stringContaining("Japan"),
      expect.stringContaining("Mexico"),
    ]);

    fireEvent.click(within(selected).getByRole("button", { name: "Remove Japan" }));
    expect(homes()).toBe("MX");
    // Tapping a checked row in the list also removes it.
    fireEvent.click(within(placeList()).getByRole("checkbox", { name: "Mexico" }));
    expect(homes()).toBe("");
    expect(screen.queryByRole("list", { name: "Selected" })).toBeNull();
  });

  it("a saved home shows under Selected on resume, named from the place list (AC-01-03)", async () => {
    render(<Harness initial={{ ...DEFAULT_ANSWERS, homes: ["XT"] }} search={fakeSearch()} />);
    const selected = await screen.findByRole("list", { name: "Selected" });
    expect(within(selected).getByText("Testland, North")).toBeTruthy();
  });

  it("a selection made from search results stays named after the search is cleared", async () => {
    render(<Harness search={fakeSearch()} />);
    await findInPlaces("Mexico");
    const box = screen.getByRole("searchbox", { name: "Search places" });
    fireEvent.change(box, { target: { value: "Korea" } });
    fireEvent.click(await findInPlaces("South Korea"));
    fireEvent.change(box, { target: { value: "" } });
    await waitFor(() => expect(within(placeList()).getAllByRole("checkbox")).toHaveLength(4));
    expect(within(screen.getByRole("list", { name: "Selected" })).getByText("South Korea")).toBeTruthy();
  });

  it("has the optional first-name field (AC-01-08)", () => {
    render(<Harness search={fakeSearch()} />);
    fireEvent.change(screen.getByRole("textbox", { name: "First name (optional)" }), { target: { value: "Mei" } });
    expect(screen.getByTestId("name").textContent).toBe("Mei");
  });

  it("shows an error with Try again when places cannot load", async () => {
    let fail = true;
    const search: PlaceSearch = vi.fn(async () => {
      if (fail) throw new Error("offline");
      return ALL;
    });
    render(<Harness search={search} />);
    const retry = await screen.findByRole("button", { name: "Try again" });
    fail = false;
    await act(async () => fireEvent.click(retry));
    expect(await findInPlaces("Mexico")).toBeTruthy();
  });

  it("can leave out the first name field (the rating study collects no name, AC-11-30)", async () => {
    render(<HomeStep answers={DEFAULT_ANSWERS} onChange={() => {}} search={fakeSearch()} askName={false} />);
    expect(await findInPlaces("Japan")).toBeTruthy();
    expect(screen.queryByText("Your name")).toBeNull();
    expect(screen.queryByLabelText("First name (optional)")).toBeNull();
  });

  it("Continue needs a place; without one only Skip for now moves on (AC-01-09)", () => {
    expect(homeStepCanContinue(DEFAULT_ANSWERS)).toBe(false);
    expect(homeStepCanContinue({ ...DEFAULT_ANSWERS, homes: ["JP"] })).toBe(true);
  });
});
