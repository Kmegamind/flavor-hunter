// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

import { MY_TASTE_CACHE_KEY, saveMyTasteCache } from "./cache";
import type { MyTasteView } from "./model";
import { MyTasteScreen } from "./my-taste-screen";

// Issue #253: the card shows up to 2 taste-profile tags (AC-05-01) and the view carries the Taste profile (AC-05-28).
const VIEW: MyTasteView = {
  displayName: "Maya",
  level: { level: 4, name: "Wanderer" },
  next: { name: "Navigator", placesMissing: 4 },
  progress: 0,
  tags: ["Hot & sour broth", "Crispy & sauced"],
  tasteProfile: {
    tags: [
      {
        tagId: "t_broth",
        name: "Hot & sour broth",
        examples: [
          { dishId: "A/common", name: "Dish Alpha", crave: true },
          { dishId: "B/common", name: "Dish Beta", crave: false },
        ],
      },
      {
        tagId: "t_crisp",
        name: "Crispy & sauced",
        examples: [
          { dishId: "C/common", name: "Dish Gamma", crave: true },
          { dishId: "D/common", name: "Dish Delta", crave: false },
        ],
      },
    ],
    startingDishes: [],
  },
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
    const card = screen.getByRole("button", { name: /Share your taste/ });
    for (const tag of VIEW.tags) expect(card.textContent).toContain(tag);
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

  it("shows at most 2 tags on the card, even when the Taste profile has more (AC-05-01)", () => {
    const three = { ...VIEW, tags: ["Hot & sour broth", "Crispy & sauced", "Noodle soups"] };
    render(<MyTasteScreen result={{ ok: true, data: three }} cacheOwner="o1" />);
    const card = screen.getByRole("button", { name: /Share your taste/ });
    expect(card.textContent).not.toContain("Noodle soups");
  });

  it("renders the rules summary row in its slot", () => {
    render(<MyTasteScreen result={{ ok: true, data: VIEW }} cacheOwner="o1" rulesRow={<p>rules slot</p>} />);
    expect(screen.getByText("rules slot")).toBeTruthy();
  });
});

describe("sections (issue #253; AC-05-17, AC-05-28, AC-05-29; DESIGN 6.8)", () => {
  it("orders the sections: identity card, Taste profile (with Food rules), My dishes, Food passport", () => {
    render(<MyTasteScreen result={{ ok: true, data: VIEW }} cacheOwner="o1" rulesRow={<p>rules slot</p>} />);
    const headings = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(headings).toEqual(["Taste profile", "My dishes", "Food passport"]);
    // The Food rules row is part of the Taste profile section, before My dishes (DESIGN 6.8 row 2).
    const rules = screen.getByText("rules slot");
    const myDishes = screen.getByRole("heading", { level: 2, name: "My dishes" });
    expect(rules.compareDocumentPosition(myDishes) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText("Dish Alpha", { exact: false })).toBeTruthy();
  });

  it("the default My dishes rows are Liked, Want to eat and Not for me; no Loved, Want to try or No impression list", () => {
    render(<MyTasteScreen result={{ ok: true, data: VIEW }} cacheOwner="o1" />);
    const section = screen.getByRole("list", { name: "My dishes" });
    expect(section.textContent).toContain("Liked");
    expect(section.textContent).toContain("Want to eat");
    expect(section.textContent).toContain("Not for me");
    expect(section.textContent).not.toMatch(/Loved|Want to try|No impression/);
  });

  it("has no comfort zone, band, sweet spot or All flavors anywhere (AC-05-05 to AC-05-12 retired, AC-12-03)", () => {
    const { container } = render(<MyTasteScreen result={{ ok: true, data: VIEW }} cacheOwner="o1" />);
    const text = container.textContent ?? "";
    expect(text).not.toMatch(/comfort zone|sweet spot|All flavors|Show all flavors/i);
    expect(container.querySelector("[role=slider], input[type=range], meter")).toBeNull();
    // Only the level progress bar (AC-05-01) is a progressbar.
    expect(screen.getAllByRole("progressbar")).toHaveLength(1);
  });

  it("hides the Taste profile before onboarding is done (DESIGN 6.8 row 2)", () => {
    render(<MyTasteScreen result={{ ok: true, data: { ...VIEW, onboarded: false } }} cacheOwner="o1" />);
    expect(screen.queryByRole("heading", { name: "Taste profile" })).toBeNull();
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
      "My taste: Hot & sour broth, Crispy & sauced. Level 4 · Wanderer on Flavor Hunter.",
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

/**
 * Round 4, design review 2 blocking (AC-05-01, AC-05-03, AC-05-04; AC-12-20): "Not right" on a Taste profile tag
 * changes the identity card at once. The card shows the first 2 tags still visible in the Taste profile, and the
 * share text leaves the hidden tag out. Undo restores both.
 */
describe("hiding a tag updates the card and the share text at once (round 4)", () => {
  const THREE: MyTasteView = {
    ...VIEW,
    tasteProfile: {
      tags: [
        ...VIEW.tasteProfile!.tags,
        {
          tagId: "t_noodle",
          name: "Noodle soups",
          examples: [
            { dishId: "E/common", name: "Dish Epsilon", crave: true },
            { dishId: "F/common", name: "Dish Zeta", crave: false },
          ],
        },
      ],
      startingDishes: [],
    },
  };
  const tagApi = { hide: vi.fn(async () => {}), unhide: vi.fn(async () => {}) };
  const cardText = () => screen.getByRole("button", { name: /Share your taste/ }).textContent ?? "";

  async function sharedText(share: ReturnType<typeof vi.fn>) {
    share.mockClear();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Share your taste/ }));
    });
    return (share.mock.calls[0]![0] as ShareData).text;
  }

  it('"Not right" drops the tag from the card and the share text; Undo brings both back', async () => {
    const share = vi.fn<(data: ShareData) => Promise<void>>(async () => {});
    vi.stubGlobal("navigator", { ...navigator, share });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 204 })));
    render(<MyTasteScreen result={{ ok: true, data: THREE }} cacheOwner="o1" tagApi={tagApi} />);
    expect(cardText()).toContain("Hot & sour broth");
    expect(cardText()).not.toContain("Noodle soups");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Not right: Hot & sour broth" }));
    });
    expect(cardText()).not.toContain("Hot & sour broth");
    expect(cardText()).toContain("Crispy & sauced");
    expect(cardText()).toContain("Noodle soups");
    expect(await sharedText(share)).toBe("My taste: Crispy & sauced, Noodle soups. Level 4 · Wanderer on Flavor Hunter.");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    });
    expect(cardText()).toContain("Hot & sour broth");
    expect(cardText()).toContain("Crispy & sauced");
    expect(cardText()).not.toContain("Noodle soups");
    expect(await sharedText(share)).toBe("My taste: Hot & sour broth, Crispy & sauced. Level 4 · Wanderer on Flavor Hunter.");
  });

  it("hiding the only tags leaves the card with no tag and a share text without the tag part (AC-05-04)", async () => {
    const share = vi.fn<(data: ShareData) => Promise<void>>(async () => {});
    vi.stubGlobal("navigator", { ...navigator, share });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 204 })));
    render(<MyTasteScreen result={{ ok: true, data: VIEW }} cacheOwner="o1" tagApi={tagApi} />);
    for (const name of ["Hot & sour broth", "Crispy & sauced"]) {
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: `Not right: ${name}` }));
      });
    }
    expect(cardText()).not.toMatch(/Hot & sour broth|Crispy & sauced/);
    expect(await sharedText(share)).toBe("Level 4 · Wanderer on Flavor Hunter.");
  });
});
