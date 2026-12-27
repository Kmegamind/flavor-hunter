// @vitest-environment jsdom
/**
 * Issue #253: the Taste profile section on My Taste (docs/features/05-my-taste.md AC-05-28, AC-05-29, AC-05-13;
 * 12 AC-12-20; DESIGN 6.8 row 2; PRD rules 3, 4 and 7).
 *
 * Interface these tests pin (src/features/my-taste/taste-profile-section.tsx; the view type in ./model.ts):
 *
 *   <TasteProfileSection view={TasteProfileView} rulesRow?={ReactNode} api?={TagActionsApi} />  (needs a ToastProvider)
 *   TasteProfileView = { tags: { tagId, name, examples: { dishId, name, crave }[] }[],
 *                        startingDishes: { dishId, name, place: { name, flag }, tileHue }[] }
 *   TagActionsApi = { hide(tagId: string): Promise<void>; unhide(tagId: string): Promise<void> }
 *     (the default posts to /api/my-taste/tags/hide and /unhide, src/server/my-taste/tag-actions.ts)
 *
 * Layout (DESIGN 6.8 row 2): prominent header "Taste profile"; one row per tag, the tag name, a "Not right" button
 * named "Not right: {tag}", and the example dishes joined by " · ", each Crave dish led by a star; "Not right" removes
 * the row and shows the toast "Tag hidden." with Undo. With no tag: a "Starting dishes" header and the starting dishes,
 * with no "Not right". Under it: a "Food rules" header and the rules row (a slot: src/features/my-rules/).
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "../../ui";
import type { TasteProfileView } from "./model";
import { TasteProfileSection, type TagActionsApi } from "./taste-profile-section";

afterEach(cleanup);

const ex = (dishId: string, name: string, crave: boolean) => ({ dishId, name, crave });
const VIEW: TasteProfileView = {
  tags: [
    { tagId: "t_broth", name: "Hot & sour broth", examples: [ex("A/common", "Dish Alpha", true), ex("B/common", "Dish Beta", false)] },
    {
      tagId: "t_crisp",
      name: "Crispy & sauced",
      examples: [ex("C/common", "Dish Gamma", true), ex("D/common", "Dish Delta", true), ex("E/common", "Dish Epsilon", false)],
    },
  ],
  startingDishes: [],
};
const STARTING: TasteProfileView = {
  tags: [],
  startingDishes: [
    { dishId: "S1/common", name: "Starter One", place: { name: "Testland", flag: null }, tileHue: 30 },
    { dishId: "S2/common", name: "Starter Two", place: { name: "Japan", flag: "\u{1F1EF}\u{1F1F5}" }, tileHue: 200 },
  ],
};

function fakeApi(fail = false) {
  const calls: string[] = [];
  const api: TagActionsApi = {
    hide: vi.fn(async (tagId: string) => {
      calls.push(`hide:${tagId}`);
      if (fail) throw new Error("offline");
    }),
    unhide: vi.fn(async (tagId: string) => {
      calls.push(`unhide:${tagId}`);
    }),
  };
  return { api, calls };
}

function renderSection(view: TasteProfileView, api = fakeApi().api, rulesRow?: React.ReactNode) {
  return render(
    <ToastProvider>
      <TasteProfileSection view={view} api={api} rulesRow={rulesRow} />
    </ToastProvider>,
  );
}

describe("tags (AC-05-28, DESIGN 6.8 row 2)", () => {
  it('shows the "Taste profile" header and one row per tag with its examples joined by " · "', () => {
    renderSection(VIEW);
    expect(screen.getByRole("heading", { name: "Taste profile" })).toBeTruthy();
    expect(screen.getByText("Hot & sour broth")).toBeTruthy();
    expect(screen.getByText("Crispy & sauced")).toBeTruthy();
    const broth = screen.getByText("Hot & sour broth").closest("li")!;
    expect(broth.textContent).toContain("Dish Alpha");
    expect(broth.textContent).toContain(" · ");
    expect(broth.textContent).toContain("Dish Beta");
    expect(broth.textContent!.indexOf("Dish Alpha")).toBeLessThan(broth.textContent!.indexOf("Dish Beta"));
  });

  it("reads \"crave\" before each Crave example and not before a Would order one", () => {
    renderSection(VIEW);
    const broth = screen.getByText("Hot & sour broth").closest("li")!;
    const text = broth.textContent!.toLowerCase();
    expect(text).toMatch(/crave\W*dish alpha/);
    expect(text).not.toMatch(/crave\W*dish beta/);
  });

  it('each tag has a "Not right: {tag}" button; rows are not links', () => {
    renderSection(VIEW);
    expect(screen.getByRole("button", { name: "Not right: Hot & sour broth" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Not right: Crispy & sauced" })).toBeTruthy();
    const broth = screen.getByText("Hot & sour broth").closest("li")!;
    expect(within(broth).queryByRole("link")).toBeNull();
  });

  it('"Not right" hides the tag at once, calls hide, and the toast "Tag hidden." offers Undo that brings it back (AC-12-20, PRD rule 4)', async () => {
    const f = fakeApi();
    renderSection(VIEW, f.api);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Not right: Hot & sour broth" }));
    });
    expect(screen.queryByText("Hot & sour broth")).toBeNull();
    expect(screen.getByText("Crispy & sauced")).toBeTruthy();
    expect(f.calls).toEqual(["hide:t_broth"]);
    expect(screen.getByText("Tag hidden.")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    });
    expect(f.calls).toEqual(["hide:t_broth", "unhide:t_broth"]);
    expect(screen.getByText("Hot & sour broth")).toBeTruthy();
  });

  it("a failed hide brings the tag back", async () => {
    const f = fakeApi(true);
    renderSection(VIEW, f.api);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Not right: Hot & sour broth" }));
    });
    expect(screen.getByText("Hot & sour broth")).toBeTruthy();
    expect(screen.queryByText("Tag hidden.")).toBeNull();
  });
});

describe("starting dishes fallback (AC-05-28, DESIGN 6.8 row 2)", () => {
  it('with no tag, lists the starting dishes under "Starting dishes" with name and place, and no "Not right"', () => {
    renderSection(STARTING);
    expect(screen.getByRole("heading", { name: "Taste profile" })).toBeTruthy();
    expect(screen.getByText("Starting dishes")).toBeTruthy();
    expect(screen.getByText("Starter One")).toBeTruthy();
    expect(screen.getByText("Starter Two")).toBeTruthy();
    expect(screen.getByText("Starter Two").closest("li")!.textContent).toContain("Japan");
    expect(screen.queryByRole("button", { name: /^Not right/ })).toBeNull();
  });

  it("does not show the Starting dishes header when there are tags", () => {
    renderSection(VIEW);
    expect(screen.queryByText("Starting dishes")).toBeNull();
  });
});

describe("Food rules part (AC-05-29, AC-05-13)", () => {
  it('sits under the tags with a "Food rules" header and the rules row', () => {
    renderSection(VIEW, fakeApi().api, <a href="/my-taste/rules">Food rules: Vegetarian · Medium heat</a>);
    const header = screen.getByText("Food rules");
    const row = screen.getByRole("link", { name: /^Food rules:/ });
    const tag = screen.getByText("Crispy & sauced");
    // Document order: tags, then the Food rules header, then the row.
    expect(tag.compareDocumentPosition(header) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(header.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe("no layer-1 display (AC-05-29, AC-12-03, PRD rule 3)", () => {
  it("shows no score, number, percentage, band, sweet spot or slider", () => {
    const { container } = renderSection(VIEW);
    const text = container.textContent ?? "";
    expect(text).not.toMatch(/\d/);
    expect(text.toLowerCase()).not.toMatch(/sweet spot|comfort zone|band|score|%/);
    expect(container.querySelector("input[type=range], [role=slider], [role=progressbar], meter")).toBeNull();
  });
});

/**
 * Round 3, design review blocking 2 (AC-05-28, AC-05-03; DESIGN 6.8 row 2): the server always sends the starting
 * dishes. The section shows them only when no tag is left, also when "Not right" hides the last visible tag; Undo
 * brings the tag row back and the starting dishes go away again.
 */
describe("starting dishes after the last tag is hidden (round 3, design blocking 2)", () => {
  const ONE_TAG: TasteProfileView = { tags: [VIEW.tags[0]!], startingDishes: STARTING.startingDishes };

  it("with tags, the starting dishes the server sent are not shown", () => {
    renderSection({ ...VIEW, startingDishes: STARTING.startingDishes });
    expect(screen.queryByText("Starting dishes")).toBeNull();
    expect(screen.queryByText("Starter One")).toBeNull();
  });

  it('"Not right" on the last tag shows the starting dishes; Undo brings the tag back and hides them', async () => {
    const f = fakeApi();
    renderSection(ONE_TAG, f.api);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Not right: Hot & sour broth" }));
    });
    expect(screen.queryByText("Hot & sour broth")).toBeNull();
    expect(screen.getByText("Starting dishes")).toBeTruthy();
    expect(screen.getByText("Starter One")).toBeTruthy();
    expect(screen.getByText("Starter Two")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Not right/ })).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    });
    expect(screen.getByText("Hot & sour broth")).toBeTruthy();
    expect(screen.queryByText("Starting dishes")).toBeNull();
    expect(screen.queryByText("Starter One")).toBeNull();
  });

  it("matches what a reload shows: after the hide, the section equals the one rendered from the reloaded view", async () => {
    renderSection(ONE_TAG, fakeApi().api);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Not right: Hot & sour broth" }));
    });
    const afterHide = screen.getByRole("heading", { name: "Taste profile" }).closest("section")?.textContent ?? "";
    cleanup();
    renderSection({ tags: [], startingDishes: STARTING.startingDishes });
    const reloaded = screen.getByRole("heading", { name: "Taste profile" }).closest("section")?.textContent ?? "";
    // The toast lives outside the section; the section text is the same.
    expect(afterHide).toContain("Starting dishes");
    expect(afterHide).toBe(reloaded);
  });
});
