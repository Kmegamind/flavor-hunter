// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

import { MY_TASTE_CACHE_KEY, saveMyTasteCache } from "./cache";
import type { MyTasteView } from "./model";
import { MyTasteScreen } from "./my-taste-screen";

const VIEW: MyTasteView = {
  displayName: "Maya",
  level: { level: 4, name: "Wanderer" },
  next: { name: "Navigator", placesMissing: 4 },
  progress: 0,
  tags: ["Warm-spice devotee", "Pickle & tang", "Garlic first"],
  nDishes: 9,
  nPlaces: 7,
  homes: [{ iso2: "XT", displayName: "Testland", flag: null }],
  onboarded: true,
};

beforeEach(() => {
  window.localStorage.clear();
  refresh.mockReset();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("My Taste identity card (AC-05-01)", () => {
  it("shows level, name, tags, counts, home and the progress caption", () => {
    render(<MyTasteScreen result={{ ok: true, data: VIEW }} cacheOwner="o1" />);
    expect(screen.getByRole("heading", { level: 1, name: "My Taste" })).toBeTruthy();
    expect(screen.getByText("Level 4 · Wanderer")).toBeTruthy();
    expect(screen.getByText("Maya")).toBeTruthy();
    for (const tag of VIEW.tags) expect(screen.getByText(tag)).toBeTruthy();
    expect(screen.getByText("9 dishes · 7 places")).toBeTruthy();
    expect(screen.getByText(/Home:/).textContent).toContain("Testland");
    expect(screen.getByText("4 more places to Navigator")).toBeTruthy();
    expect(screen.getByRole("progressbar")).toBeTruthy();
    expect(screen.queryByText("Couldn't refresh")).toBeNull();
  });

  it("shows no name when none is set, and no bar or caption at the top level", () => {
    render(
      <MyTasteScreen
        result={{ ok: true, data: { ...VIEW, displayName: null, next: null, progress: null } }}
        cacheOwner="o1"
      />,
    );
    expect(screen.queryByText("Maya")).toBeNull();
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.queryByText(/more places? to/)).toBeNull();
  });

  it("renders the rules summary row in its slot", () => {
    render(<MyTasteScreen result={{ ok: true, data: VIEW }} cacheOwner="o1" rulesRow={<p>rules slot</p>} />);
    expect(screen.getByText("rules slot")).toBeTruthy();
  });

  it("hides the comfort zone section before onboarding is done (AC-05-12)", () => {
    const { rerender } = render(<MyTasteScreen result={{ ok: true, data: VIEW }} cacheOwner="o1" />);
    expect(screen.getByRole("heading", { name: "Your comfort zone" })).toBeTruthy();
    rerender(<MyTasteScreen result={{ ok: true, data: { ...VIEW, onboarded: false } }} cacheOwner="o1" />);
    expect(screen.queryByRole("heading", { name: "Your comfort zone" })).toBeNull();
  });
});

describe("share (AC-05-04, AC-09-10)", () => {
  it("tapping the card opens the share sheet with the exact text and logs identity_shared", async () => {
    const share = vi.fn<(data: ShareData) => Promise<void>>(async () => {});
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("navigator", { ...navigator, share });
    vi.stubGlobal("fetch", fetchMock);
    render(<MyTasteScreen result={{ ok: true, data: VIEW }} cacheOwner="o1" />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Share your taste/ }));
    });
    expect(share).toHaveBeenCalledTimes(1);
    expect(share.mock.calls[0][0].text).toBe(
      "I'm a Warm-spice devotee, Pickle & tang eater. Level 4 · Wanderer on Flavor Hunter.",
    );
    expect(fetchMock).toHaveBeenCalledWith("/api/my-taste/shared", expect.objectContaining({ method: "POST" }));
  });

  it("does not log identity_shared when the user cancels the sheet", async () => {
    const share = vi.fn(async () => {
      throw new DOMException("cancelled", "AbortError");
    });
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("navigator", { ...navigator, share });
    vi.stubGlobal("fetch", fetchMock);
    render(<MyTasteScreen result={{ ok: true, data: VIEW }} cacheOwner="o1" />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Share your taste/ }));
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("error and cached states (AC-05-25)", () => {
  it("keeps a copy of a good load in the browser", () => {
    render(<MyTasteScreen result={{ ok: true, data: VIEW }} cacheOwner="o1" />);
    expect(JSON.parse(window.localStorage.getItem(MY_TASTE_CACHE_KEY)!)).toEqual({ owner: "o1", data: VIEW });
  });

  it("shows the error with Try again when the load fails and nothing is cached", () => {
    render(<MyTasteScreen result={{ ok: false }} cacheOwner="o1" />);
    expect(screen.getByText("Couldn't load your taste.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("shows the cached card read-only with 'Couldn't refresh' and Try again", () => {
    saveMyTasteCache("o1", VIEW);
    render(<MyTasteScreen result={{ ok: false }} cacheOwner="o1" />);
    expect(screen.getByText("Couldn't refresh")).toBeTruthy();
    expect(screen.getByText("Level 4 · Wanderer")).toBeTruthy();
    // Read-only: the card is not a share button.
    expect(screen.queryByRole("button", { name: /Share your taste/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("never shows another user's cached card", () => {
    saveMyTasteCache("someone-else", VIEW);
    render(<MyTasteScreen result={{ ok: false }} cacheOwner="o1" />);
    expect(screen.queryByText("Maya")).toBeNull();
    expect(screen.getByText("Couldn't load your taste.")).toBeTruthy();
  });
});
