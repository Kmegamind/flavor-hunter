// @vitest-environment jsdom
/**
 * Issue #282: the one shared picker behind the reason chips "Has something I don't eat" (ingredient mode) and "Not the
 * version I know" (version mode), used by How was it? (04), and later the batch recap (03, #249) and the Today card
 * menu (02, #251).
 *
 * Specs: docs/features/12-taste-model.md AC-12-05, AC-12-30; 02-today.md AC-02-36; 04-feedback.md AC-04-07;
 * 07-dietary-safety.md AC-07-26. Owner decisions 2026-12-25 (issue #282 brief): the ingredient picker lists that dish's
 * `dish_ingredients`; the version picker lists only versions that pass the user's rules, and with none it says
 * "No other version fits your rules." and records nothing; cancel records nothing (AC-02-36).
 *
 * Interface these tests expect (proposed by the test writer; a rename goes through a test change request):
 *   src/features/picker/dish-picker.tsx  `DishPicker({ mode, versionId, api, onPicked, onCancel })`
 *   src/features/picker/api.ts           `PickerApi`: `ingredients(versionId)`, `versions(versionId)`,
 *                                        `pickIngredient(versionId, term, ingredient)` (round 4, F3: the row's
 *                                        ingredient names the row), `pickVersion(versionId, pickedVersionId)`,
 *                                        `undoVersion(choiceId)`
 * The picker is a dialog. Tapping an option row is the confirmation (iOS list selection); a "Cancel" button, Escape
 * or the scrim close it without a pick. The pick is written by the picker itself (the same on every surface), and
 * `onPicked` is called only after the write succeeded.
 * Synthetic data only.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { IngredientOptionView, PickerApi } from "./api";
import { DishPicker } from "./dish-picker";

afterEach(cleanup);

const DISH = "pho/common";
const INGREDIENTS = [
  { ingredient: "Beef broth", term: "beef broth", optional: false },
  { ingredient: "Rice noodles", term: "rice noodles", optional: false },
  { ingredient: "Cilantro", term: "cilantro", optional: false },
  { ingredient: "Lime", term: "lime", optional: true },
];
const VERSIONS = [
  { versionId: "pho/chicken", name: "Pho", variantLabel: "Chicken" },
  { versionId: "pho/vegan", name: "Pho", variantLabel: "Vegan" },
];

function setup(
  mode: "ingredient" | "version",
  options: { versions?: typeof VERSIONS; failWrite?: boolean; ingredients?: readonly IngredientOptionView[] } = {},
) {
  const api = {
    ingredients: vi.fn(async (): Promise<readonly IngredientOptionView[]> => options.ingredients ?? INGREDIENTS),
    versions: vi.fn(async () => options.versions ?? VERSIONS),
    pickIngredient: vi.fn(async (_v: string, term: string) => {
      if (options.failWrite) throw new Error("offline");
      return { term };
    }),
    pickVersion: vi.fn(async () => {
      if (options.failWrite) throw new Error("offline");
      return { choiceId: "choice-1" };
    }),
    undoVersion: vi.fn(async () => {}),
  } satisfies PickerApi;
  const onPicked = vi.fn();
  const onCancel = vi.fn();
  const view = render(<DishPicker mode={mode} versionId={DISH} api={api} onPicked={onPicked} onCancel={onCancel} />);
  return { api, onPicked, onCancel, view };
}

const writes = (api: ReturnType<typeof setup>["api"]) =>
  api.pickIngredient.mock.calls.length + api.pickVersion.mock.calls.length + api.undoVersion.mock.calls.length;

const tap = async (el: HTMLElement) => {
  await act(async () => fireEvent.click(el));
};

// Review finding F3 (review-correctness.md #3, AC-12-32): two rows may share their first term. Each row has its own key
// and each tap sends its own row (the third argument, the row's ingredient), so the server writes that row's terms only.
describe("[F3] rows that share a first term stay distinct (AC-12-32)", () => {
  const LAMB: readonly IngredientOptionView[] = [
    { ingredient: "Lamb liver", term: "lamb", terms: ["lamb", "offal"], optional: false },
    { ingredient: "Lamb shoulder", term: "lamb", terms: ["lamb"], optional: false },
  ];

  it("both rows render with distinct React keys (no duplicate-key warning)", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      setup("ingredient", { ingredients: LAMB });
      const dialog = await screen.findByRole("dialog");
      expect(await within(dialog).findByRole("button", { name: "Lamb liver" })).toBeTruthy();
      expect(within(dialog).getByRole("button", { name: "Lamb shoulder" })).toBeTruthy();
      const keyWarnings = errors.mock.calls.filter((c) => c.some((a) => typeof a === "string" && /same key/i.test(a)));
      expect(keyWarnings, "duplicate key warnings").toEqual([]);
    } finally {
      errors.mockRestore();
    }
  });

  it.each([
    ["Lamb shoulder"],
    ["Lamb liver"],
  ])("tapping %s sends that row: its term and its own ingredient", async (name) => {
    const { api } = setup("ingredient", { ingredients: LAMB });
    await tap(await screen.findByRole("button", { name }));
    expect(api.pickIngredient).toHaveBeenCalledTimes(1);
    expect(api.pickIngredient).toHaveBeenCalledWith(DISH, "lamb", name);
  });
});

describe("ingredient mode: Has something I don't eat (AC-12-05, AC-04-07)", () => {
  it("is a dialog that lists the dish's ingredients, one option each, in the order the server gave", async () => {
    const { api } = setup("ingredient");
    const dialog = await screen.findByRole("dialog");
    expect(api.ingredients).toHaveBeenCalledWith(DISH);
    for (const { ingredient } of INGREDIENTS) {
      expect(await within(dialog).findByRole("button", { name: ingredient })).toBeTruthy();
    }
    const names = within(dialog)
      .getAllByRole("button")
      .map((b) => b.textContent?.trim())
      .filter((n) => INGREDIENTS.some((i) => i.ingredient === n));
    expect(names).toEqual(INGREDIENTS.map((i) => i.ingredient));
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeTruthy();
  });

  it("tapping an ingredient stores it as a skip term, then reports the pick (AC-07-26)", async () => {
    const { api, onPicked, onCancel } = setup("ingredient");
    await tap(await screen.findByRole("button", { name: "Cilantro" }));
    expect(api.pickIngredient).toHaveBeenCalledTimes(1);
    expect(api.pickIngredient).toHaveBeenCalledWith(DISH, "cilantro", "Cilantro");
    expect(onPicked).toHaveBeenCalledWith(expect.objectContaining({ kind: "ingredient", term: "cilantro" }));
    expect(onCancel).not.toHaveBeenCalled();
    expect(api.pickVersion).not.toHaveBeenCalled();
  });

  it("Cancel records nothing and reports a cancel, not a pick (AC-02-36)", async () => {
    const { api, onPicked, onCancel } = setup("ingredient");
    await screen.findByRole("button", { name: "Cilantro" });
    await tap(screen.getByRole("button", { name: "Cancel" }));
    expect(writes(api)).toBe(0);
    expect(onPicked).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("Escape closes it like Cancel: nothing recorded (AC-02-36)", async () => {
    const { api, onPicked, onCancel } = setup("ingredient");
    const dialog = await screen.findByRole("dialog");
    await screen.findByRole("button", { name: "Cilantro" });
    await act(async () => fireEvent.keyDown(dialog, { key: "Escape" }));
    expect(writes(api)).toBe(0);
    expect(onPicked).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("a failed write reports no pick and says so; nothing counts as picked", async () => {
    const { onPicked } = setup("ingredient", { failWrite: true });
    await tap(await screen.findByRole("button", { name: "Cilantro" }));
    expect(onPicked).not.toHaveBeenCalled();
    expect(await screen.findByRole("alert")).toBeTruthy();
  });
});

describe("version mode: Not the version I know (AC-12-05, AC-12-30)", () => {
  it("lists the versions the server offers (only ones that pass the user's rules), by name", async () => {
    const { api } = setup("version");
    const dialog = await screen.findByRole("dialog");
    expect(api.versions).toHaveBeenCalledWith(DISH);
    for (const v of VERSIONS) {
      expect(await within(dialog).findByRole("button", { name: new RegExp(v.variantLabel) })).toBeTruthy();
    }
    expect(api.ingredients).not.toHaveBeenCalled();
  });

  it("tapping a version stores it as the version choice, then reports the pick (AC-12-05, AC-12-24)", async () => {
    const { api, onPicked } = setup("version");
    await tap(await screen.findByRole("button", { name: /Vegan/ }));
    expect(api.pickVersion).toHaveBeenCalledTimes(1);
    expect(api.pickVersion).toHaveBeenCalledWith(DISH, "pho/vegan");
    expect(onPicked).toHaveBeenCalledWith(expect.objectContaining({ kind: "version", versionId: "pho/vegan", choiceId: "choice-1" }));
    expect(api.pickIngredient).not.toHaveBeenCalled();
  });

  it("Cancel records nothing (AC-02-36)", async () => {
    const { api, onPicked, onCancel } = setup("version");
    await screen.findByRole("button", { name: /Vegan/ });
    await tap(screen.getByRole("button", { name: "Cancel" }));
    expect(writes(api)).toBe(0);
    expect(onPicked).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('with no other version that fits, it says "No other version fits your rules." and closing records nothing (AC-12-30)', async () => {
    const { api, onPicked, onCancel } = setup("version", { versions: [] });
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("No other version fits your rules.")).toBeTruthy();
    // No option to pick: the only buttons close the picker.
    const closers = within(dialog).getAllByRole("button");
    for (const b of closers) expect(b.textContent?.trim()).toMatch(/^(Cancel|Close|OK|Done)$/);
    await tap(closers[0]!);
    expect(writes(api)).toBe(0);
    expect(onPicked).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

describe("the picker shows no numbers or scores (AC-04-14, product rule 3)", () => {
  it.each(["ingredient", "version"] as const)("%s mode", async (mode) => {
    setup(mode);
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findAllByRole("button");
    expect(dialog.textContent).not.toMatch(/\d|%/);
  });
});

describe("version rows show the version note as a subtitle (DESIGN 5.9a, AC-11-59; #300 in the Today batch #251)", () => {
  const NOTED = [
    { versionId: "pho/chicken", name: "Pho", variantLabel: "Chicken", versionNote: "Clear chicken broth with herbs." },
    { versionId: "pho/vegan", name: "Pho", variantLabel: "Vegan", versionNote: null },
  ];

  it("a row with a note shows it as a footnote secondary subtitle under the name", async () => {
    setup("version", { versions: NOTED as never });
    const row = await screen.findByRole("button", { name: /Chicken/ });
    const note = within(row).getByText("Clear chicken broth with herbs.");
    expect(note.className).toContain("text-footnote");
    expect(note.className).toContain("text-label-secondary");
  });

  it("the screen reader reads the name, then the note", async () => {
    setup("version", { versions: NOTED as never });
    const row = await screen.findByRole("button", { name: /Chicken/ });
    const text = (row.textContent ?? "").replace(/\s+/g, " ");
    expect(text.indexOf("Pho (Chicken)")).toBeGreaterThanOrEqual(0);
    expect(text.indexOf("Clear chicken broth with herbs.")).toBeGreaterThan(text.indexOf("Pho (Chicken)"));
  });

  it("a row without a note has no subtitle element", async () => {
    setup("version", { versions: NOTED as never });
    const row = await screen.findByRole("button", { name: /Vegan/ });
    expect(row.querySelector(".text-footnote")).toBeNull();
    expect((row.textContent ?? "").trim()).toBe("Pho (Vegan)");
  });
});
