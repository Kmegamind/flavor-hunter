// @vitest-environment jsdom
// "Why this" on Today cards (issue #83): docs/features/02-today.md AC-02-18, AC-02-19; 08-ai.md AC-08-10, AC-08-14.
// The reasons API is mocked: nothing here reaches the server or DeepSeek.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ReasonAnswer } from "../../server/ai/reasons/reasons";
import type { TodayPickView } from "../../server/today/picks";
import { ToastProvider } from "../../ui";
import { TodayCardMenu } from "../card-menu/today-card-menu";

import { reasonsApi } from "./api";
import { REPORTED_TOAST, resetReasons } from "./store";
import { TodayReason } from "./today-reason";

vi.mock("./api", () => ({ reasonsApi: { fetch: vi.fn(), report: vi.fn() } }));
const api = vi.mocked(reasonsApi);

const FACTS = { texture: "crisp", ingredient: "pork belly", flavor: "deep savory flavors", stillLearning: false } as const;
const TEMPLATE = "Crisp pork belly from Testland. Picked because you like deep savory flavors.";

const pick = (slot: number, facts: TodayPickView["reasonFacts"] | null = FACTS): TodayPickView => ({
  slot,
  segment: slot <= 3 ? "cook" : "eat",
  tag: null,
  isHomePick: false,
  dietaryRules: [],
  notes: [],
  dish: {
    dishId: `D-${slot}/ref`,
    name: `Dish ${slot}`,
    variantLabel: null,
    countryCode: "XT",
    region: "Test Region",
    mealRole: "main",
    makeTimeMin: null,
    homeMakeDifficulty: null,
    eatOutUs: null,
    hiddenIngredientRisks: null,
  },
  ...(facts ? { reasonFacts: facts } : {}),
});

const aiText = (slot: number) => `Crisp pork belly number ${slot}. It sits close to a dish you picked.`;

let resolveFetch: (answers: ReasonAnswer[]) => void;

beforeEach(() => {
  resetReasons();
  api.fetch.mockReset();
  api.report.mockReset();
  api.fetch.mockImplementation(
    () =>
      new Promise<ReasonAnswer[]>((resolve) => {
        resolveFetch = resolve;
      }),
  );
  api.report.mockResolvedValue(undefined);
});
afterEach(cleanup);

const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)));

function renderCards(picks: TodayPickView[]) {
  return render(
    <ToastProvider>
      {picks.map((p) => (
        <div key={p.slot} data-testid={`card-${p.slot}`}>
          <TodayReason pick={p} place="Testland" />
          <TodayCardMenu pick={p} place="Testland" />
        </div>
      ))}
    </ToastProvider>,
  );
}

/** The reason text a sighted user sees for a slot (the layer not hidden from assistive tech). */
function shown(slot: number): string | null {
  const layer = screen.getByTestId(`card-${slot}`).querySelector('[data-reason-layer]:not([aria-hidden="true"])');
  return layer?.textContent ?? null;
}

describe("TodayReason (AC-02-18, AC-08-10)", () => {
  it("shows the template reason at once, led by Why this, with no loader covering the card", () => {
    renderCards([pick(1)]);
    expect(shown(1)).toBe(`Why this ${TEMPLATE}`);
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("requests the reasons of all six cards in one call", async () => {
    renderCards([1, 2, 3, 4, 5, 6].map((s) => pick(s)));
    await flush();
    expect(api.fetch).toHaveBeenCalledTimes(1);
    expect(api.fetch.mock.calls[0][0]).toEqual([1, 2, 3, 4, 5, 6].map((s) => `D-${s}/ref`));
  });

  it("cross-fades to the AI reason when it arrives; the template stays in place so the block only grows", async () => {
    renderCards([pick(1), pick(2)]);
    await flush();
    await act(async () =>
      resolveFetch([
        { dishId: "D-1/ref", template: TEMPLATE, ai: aiText(1) },
        { dishId: "D-2/ref", template: TEMPLATE, ai: null },
      ]),
    );
    expect(shown(1)).toBe(`Why this ${aiText(1)}`);
    const layers = screen.getByTestId("card-1").querySelectorAll("[data-reason-layer]");
    expect(layers).toHaveLength(2);
    expect(layers[0].getAttribute("aria-hidden")).toBe("true");
    expect(layers[0].className).toMatch(/opacity-0/);
    expect(layers[0].className).toMatch(/transition-opacity/);
    // No AI reason (failed a check, timed out): the template stays.
    expect(shown(2)).toBe(`Why this ${TEMPLATE}`);
  });

  it("keeps the template when the request fails", async () => {
    api.fetch.mockRejectedValueOnce(new Error("offline"));
    renderCards([pick(1)]);
    await flush();
    await flush();
    expect(shown(1)).toBe(`Why this ${TEMPLATE}`);
  });

  it("takes the template from the answer for a card built without reason facts (a swapped-in dish)", async () => {
    renderCards([pick(4, null)]);
    expect(shown(4)).toBeNull();
    await flush();
    await act(async () => resolveFetch([{ dishId: "D-4/ref", template: "Rice from Testland. We're still learning your taste.", ai: null }]));
    expect(shown(4)).toBe("Why this Rice from Testland. We're still learning your taste.");
  });

  it("does not ask again for a dish it already has", async () => {
    const first = renderCards([pick(1)]);
    await flush();
    await act(async () => resolveFetch([{ dishId: "D-1/ref", template: TEMPLATE, ai: aiText(1) }]));
    first.unmount();
    renderCards([pick(1)]);
    await flush();
    expect(api.fetch).toHaveBeenCalledTimes(1);
    expect(shown(1)).toBe(`Why this ${aiText(1)}`);
  });
});

describe("Report this reason (AC-08-14)", () => {
  async function report(slot: number) {
    fireEvent.click(screen.getByRole("button", { name: `More for Dish ${slot}` }));
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: "Report this reason" })));
  }

  it("hides the AI reason at once, shows the template, stores dish id and text, and thanks the user", async () => {
    renderCards([pick(1)]);
    await flush();
    await act(async () => resolveFetch([{ dishId: "D-1/ref", template: TEMPLATE, ai: aiText(1) }]));
    await report(1);
    expect(shown(1)).toBe(`Why this ${TEMPLATE}`);
    expect(api.report).toHaveBeenCalledWith("D-1/ref", aiText(1));
    expect(screen.getByRole("status").textContent).toContain(REPORTED_TOAST);
    expect(REPORTED_TOAST).toBe("Thanks. We've hidden it.");
  });

  it("the reported text stays hidden but keeps its room, so the buttons below do not move up", async () => {
    renderCards([pick(1)]);
    await flush();
    await act(async () => resolveFetch([{ dishId: "D-1/ref", template: TEMPLATE, ai: aiText(1) }]));
    await report(1);
    const hidden = [...screen.getByTestId("card-1").querySelectorAll("[data-reason-layer]")].find((l) =>
      l.textContent?.includes(aiText(1)),
    );
    expect(hidden?.getAttribute("aria-hidden")).toBe("true");
    expect(hidden?.className).toMatch(/invisible|opacity-0/);
  });

  it("reporting the template hides it too", async () => {
    renderCards([pick(1)]);
    await flush();
    await act(async () => resolveFetch([{ dishId: "D-1/ref", template: TEMPLATE, ai: null }]));
    await report(1);
    expect(api.report).toHaveBeenCalledWith("D-1/ref", TEMPLATE);
    expect(shown(1)).toBeNull();
  });

  it("shows the reason again and says so when the report cannot be saved", async () => {
    api.report.mockRejectedValueOnce(new Error("offline"));
    renderCards([pick(1)]);
    await flush();
    await act(async () => resolveFetch([{ dishId: "D-1/ref", template: TEMPLATE, ai: aiText(1) }]));
    await report(1);
    await flush();
    expect(shown(1)).toBe(`Why this ${aiText(1)}`);
    expect(screen.getAllByRole("status").map((s) => s.textContent).join(" ")).toContain("Couldn't save. Try again.");
  });
});
