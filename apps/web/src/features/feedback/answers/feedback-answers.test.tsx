// @vitest-environment jsdom
/**
 * The "How was it?" answers on the shared scale (issue #252; docs/features/04-feedback.md AC-04-01, AC-04-07,
 * AC-04-08, AC-04-09, AC-04-14, AC-04-16; DESIGN 6.7). Loved it / It was fine / Not for me is retired (2026-12-23).
 * Issue #282 adds the two picker chips back (AC-04-07, AC-12-05, AC-02-36): the sheet passes the eaten version and the
 * shared picker's API (src/features/picker/api.ts) to `FeedbackAnswers` as `versionId` and `pickerApi`.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Heart } from "@phosphor-icons/react/dist/ssr/Heart";
import { Star } from "@phosphor-icons/react/dist/ssr/Star";
import { ThumbsDown } from "@phosphor-icons/react/dist/ssr/ThumbsDown";

import { ToastProvider } from "../../../ui";
import type { PickerApi } from "../../picker/api";
import type { FeedbackApi } from "../api";
import { FeedbackAnswers } from "./feedback-answers";

afterEach(cleanup);

const MEAL = "00000000-0000-4000-b000-000000000001";
/** The version the meal log holds (the dish eaten, AC-12-02). */
const DISH = "pho/common";

/** The shared reason chips this sheet shows, in screen order (AC-04-07, DESIGN 6.7; #282 adds the picker chips back). */
const ALL_CHIPS: readonly [label: string, value: string][] = [
  ["Too spicy", "too_spicy"],
  ["Too sweet", "too_sweet"],
  ["Has something I don't eat", "has_avoided"],
  ["Not the version I know", "other_version"],
  ["Don't show again", "dont_show"],
];
/** The toggle chips (AC-04-07); the other two open their pickers (AC-12-05). */
const CHIPS = ALL_CHIPS.filter(([, value]) => value !== "has_avoided" && value !== "other_version");
const INGREDIENT_CHIP = "Has something I don't eat";
const VERSION_CHIP = "Not the version I know";

function setup(options: { fail?: boolean } = {}) {
  const api = {
    opened: vi.fn(async () => {}),
    answer: vi.fn(async () => {
      if (options.fail) throw new Error("offline");
      return { feedbackId: "fb-1" };
    }),
    undo: vi.fn(async () => {}),
  } satisfies FeedbackApi;
  const pickerApi = {
    ingredients: vi.fn(async () => [
      { ingredient: "Rice noodles", term: "rice noodles", optional: false },
      { ingredient: "Cilantro", term: "cilantro", optional: false },
    ]),
    versions: vi.fn(async () => [{ versionId: "pho/chicken", name: "Pho", variantLabel: "Chicken" }]),
    pickIngredient: vi.fn(async (_v: string, term: string) => ({ term })),
    pickVersion: vi.fn(async () => ({ choiceId: "choice-1" })),
    undoVersion: vi.fn(async () => {}),
  } satisfies PickerApi;
  const onAnswered = vi.fn();
  const onUndone = vi.fn();
  const view = render(
    <ToastProvider>
      <FeedbackAnswers
        mealLogId={MEAL}
        versionId={DISH}
        api={api}
        pickerApi={pickerApi}
        onAnswered={onAnswered}
        onUndone={onUndone}
      />
    </ToastProvider>,
  );
  return { api, pickerApi, onAnswered, onUndone, view };
}

/** Every write the picker API can make. */
const pickerWrites = (p: ReturnType<typeof setup>["pickerApi"]) =>
  p.pickIngredient.mock.calls.length + p.pickVersion.mock.calls.length + p.undoVersion.mock.calls.length;

const click = async (name: string) => {
  await act(async () => fireEvent.click(screen.getByRole("button", { name })));
};
const toast = () => screen.getByRole("status");
const undo = async () => {
  await act(async () => fireEvent.click(within(toast()).getByRole("button", { name: "Undo" })));
};

describe("FeedbackAnswers on the shared scale (#252)", () => {
  it("shows the subtitle and exactly Crave, Would order and Wouldn't order; no retired answer (AC-04-01)", () => {
    setup();
    expect(screen.getByText("It helps us pick better next time.")).toBeTruthy();
    const names = screen.getAllByRole("button").map((b) => b.textContent?.trim());
    expect(names).toEqual(["Crave", "Would order", "Wouldn't order"]);
    for (const retired of ["Loved it", "It was fine", "Not for me"]) {
      expect(screen.queryByRole("button", { name: retired })).toBeNull();
    }
    expect(screen.queryByText("What didn't work?")).toBeNull();
  });

  it("Crave stores crave, closes the sheet and says Added to Liked. with Undo (AC-04-16, AC-04-09)", async () => {
    const { api, onAnswered, onUndone } = setup();
    await click("Crave");
    expect(api.answer).toHaveBeenCalledWith(MEAL, "crave", []);
    expect(onAnswered).toHaveBeenCalledWith(expect.objectContaining({ answer: "crave", feedbackId: "fb-1" }));
    expect(toast().textContent).toContain("Added to Liked.");
    await undo();
    expect(api.undo).toHaveBeenCalledWith("fb-1");
    expect(onUndone).toHaveBeenCalledTimes(1);
  });

  it("Would order stores would_order, closes the sheet and says Added to Liked. with Undo (AC-04-16, AC-04-09)", async () => {
    const { api, onAnswered, onUndone } = setup();
    await click("Would order");
    expect(api.answer).toHaveBeenCalledWith(MEAL, "would_order", []);
    expect(onAnswered).toHaveBeenCalledWith(expect.objectContaining({ answer: "would_order", feedbackId: "fb-1" }));
    expect(toast().textContent).toContain("Added to Liked.");
    await undo();
    expect(api.undo).toHaveBeenCalledWith("fb-1");
    expect(onUndone).toHaveBeenCalledTimes(1);
  });

  it("Wouldn't order asks What didn't work? with the five shared chips in order, all off, and an enabled Done (AC-04-07, #282)", async () => {
    const { api, onAnswered, pickerApi } = setup();
    await click("Wouldn't order");
    expect(api.answer).not.toHaveBeenCalled();
    expect(onAnswered).not.toHaveBeenCalled();
    expect(screen.getByText("What didn't work?")).toBeTruthy();
    const group = screen.getByRole("group", { name: "What didn't work?" });
    expect(within(group).getAllByRole("button").map((b) => b.textContent?.trim())).toEqual(ALL_CHIPS.map(([l]) => l));
    for (const [label] of ALL_CHIPS) {
      expect(within(group).getByRole("button", { name: label }).getAttribute("aria-pressed")).toBe("false");
    }
    // Opening the reasons step opens no picker and writes nothing.
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(pickerWrites(pickerApi)).toBe(0);
    for (const absent of ["Too mild", "Too heavy", "Too sour", "Not my thing"]) {
      expect(screen.queryByRole("button", { name: absent }), absent).toBeNull();
    }
    const done = screen.getByRole("button", { name: "Done" });
    expect(done.getAttribute("aria-disabled")).toBeNull();
    expect((done as HTMLButtonElement).disabled).toBe(false);
  });

  it("chips toggle on and off with aria-pressed (AC-04-07)", async () => {
    setup();
    await click("Wouldn't order");
    await click("Too sweet");
    expect(screen.getByRole("button", { name: "Too sweet" }).getAttribute("aria-pressed")).toBe("true");
    await click("Too sweet");
    expect(screen.getByRole("button", { name: "Too sweet" }).getAttribute("aria-pressed")).toBe("false");
  });

  it("a pressed chip shows a hidden checkmark before its label; an unselected chip shows none (DESIGN 5.6, a11y)", async () => {
    setup();
    await click("Wouldn't order");
    await click("Too spicy");
    const group = screen.getByRole("group", { name: "What didn't work?" });
    const pressed = group.querySelectorAll('button[aria-pressed="true"]');
    expect(pressed).toHaveLength(1);
    const chip = pressed[0] as HTMLButtonElement;
    const mark = chip.querySelector('svg[aria-hidden="true"]');
    expect(mark, "checkmark on the pressed chip").not.toBeNull();
    // The checkmark comes before the label text.
    const label = [...chip.childNodes].find((n) => n.textContent?.includes("Too spicy"));
    expect(label).toBeTruthy();
    expect(mark!.compareDocumentPosition(label!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The accessible name stays the label alone.
    expect(screen.getByRole("button", { name: "Too spicy" })).toBe(chip);

    for (const off of group.querySelectorAll('button[aria-pressed="false"]')) {
      expect(off.querySelector("svg"), off.textContent ?? "").toBeNull();
    }
    // Unpressing removes the checkmark.
    await click("Too spicy");
    expect(screen.getByRole("button", { name: "Too spicy" }).querySelector("svg")).toBeNull();
  });

  it("Done with zero chips stores wouldnt_order with no reasons (AC-04-07, AC-04-08)", async () => {
    const { api, onAnswered } = setup();
    await click("Wouldn't order");
    await click("Done");
    expect(api.answer).toHaveBeenCalledWith(MEAL, "wouldnt_order", []);
    expect(onAnswered).toHaveBeenCalledWith(expect.objectContaining({ answer: "wouldnt_order", feedbackId: "fb-1" }));
  });

  it("Done stores the chosen chips in screen order, says Got it. ... with Undo (AC-04-08, AC-04-09)", async () => {
    const { api, onUndone } = setup();
    await click("Wouldn't order");
    await click("Don't show again");
    await click("Too spicy");
    await click("Done");
    expect(api.answer).toHaveBeenCalledWith(MEAL, "wouldnt_order", ["too_spicy", "dont_show"]);
    expect(toast().textContent).toContain("Got it. We'll show fewer dishes like this.");
    await undo();
    expect(api.undo).toHaveBeenCalledWith("fb-1");
    expect(onUndone).toHaveBeenCalledTimes(1);
  });

  it("each chip on the sheet sends its shared value (AC-04-07, TCR-1)", async () => {
    const { api } = setup();
    await click("Wouldn't order");
    for (const [label] of CHIPS) await click(label);
    await click("Done");
    expect(api.answer).toHaveBeenCalledWith(
      MEAL,
      "wouldnt_order",
      CHIPS.map(([, value]) => value),
    );
  });

  it("a failed save keeps the sheet open and says so", async () => {
    const { onAnswered } = setup({ fail: true });
    await click("Crave");
    expect(onAnswered).not.toHaveBeenCalled();
    expect(screen.getByText("Couldn't save. Try again.")).toBeTruthy();
  });

  it("never shows a score, rating number or percentage, before or after an answer (AC-04-14)", async () => {
    const { view } = setup();
    expect(view.container.textContent).not.toMatch(/\d|%/);
    await click("Wouldn't order");
    expect(view.container.textContent).not.toMatch(/\d|%/);
    for (const [label] of CHIPS) await click(label);
    await click("Done");
    expect(toast().textContent).not.toMatch(/\d|%/);
  });
});

describe("the two picker chips in How was it? (#282; AC-04-07, AC-12-05, AC-02-36, AC-07-26)", () => {
  const chip = (name: string) =>
    within(screen.getByRole("group", { name: "What didn't work?" })).getByRole("button", { name });
  const tapChip = async (name: string) => {
    await act(async () => fireEvent.click(chip(name)));
  };
  const picker = () => screen.findByRole("dialog");

  it("Has something I don't eat opens the ingredient picker for the eaten version and writes nothing yet", async () => {
    const { pickerApi, api } = setup();
    await click("Wouldn't order");
    await tapChip(INGREDIENT_CHIP);
    const dialog = await picker();
    expect(pickerApi.ingredients).toHaveBeenCalledWith(DISH);
    expect(await within(dialog).findByRole("button", { name: "Cilantro" })).toBeTruthy();
    expect(pickerWrites(pickerApi)).toBe(0);
    expect(api.answer).not.toHaveBeenCalled();
    expect(chip(INGREDIENT_CHIP).getAttribute("aria-pressed")).toBe("false");
  });

  it("cancelling the ingredient picker records nothing and leaves the chip unselected (AC-02-36, AC-04-07)", async () => {
    const { pickerApi, api } = setup();
    await click("Wouldn't order");
    await tapChip(INGREDIENT_CHIP);
    const dialog = await picker();
    await within(dialog).findByRole("button", { name: "Cilantro" });
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" })));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(pickerWrites(pickerApi)).toBe(0);
    expect(chip(INGREDIENT_CHIP).getAttribute("aria-pressed")).toBe("false");
    // Done after a cancel stores no has_avoided chip.
    await click("Done");
    expect(api.answer).toHaveBeenCalledWith(MEAL, "wouldnt_order", []);
  });

  it("a confirmed ingredient joins the skip terms, selects the chip, and Done stores has_avoided in screen order (AC-12-05, AC-07-26)", async () => {
    const { pickerApi, api } = setup();
    await click("Wouldn't order");
    await click("Too spicy");
    await tapChip(INGREDIENT_CHIP);
    const cilantro = await within(await picker()).findByRole("button", { name: "Cilantro" });
    await act(async () => fireEvent.click(cilantro));
    expect(pickerApi.pickIngredient).toHaveBeenCalledWith(DISH, "cilantro", "Cilantro");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(chip(INGREDIENT_CHIP).getAttribute("aria-pressed")).toBe("true");
    await click("Done");
    expect(api.answer).toHaveBeenCalledWith(MEAL, "wouldnt_order", ["too_spicy", "has_avoided"]);
  });

  it("Undo on the answer's toast reverts the answer but never removes the skip term (AC-04-09, AC-12-08, AC-07-26)", async () => {
    const { pickerApi, api, onUndone } = setup();
    await click("Wouldn't order");
    await tapChip(INGREDIENT_CHIP);
    await act(async () => fireEvent.click(await within(await picker()).findByRole("button", { name: "Cilantro" })));
    await click("Done");
    const before = pickerWrites(pickerApi);
    await undo();
    expect(api.undo).toHaveBeenCalledWith("fb-1");
    expect(onUndone).toHaveBeenCalledTimes(1);
    // The only picker write is the original pick: no call takes the term back.
    expect(pickerWrites(pickerApi)).toBe(before);
    expect(pickerApi.pickIngredient).toHaveBeenCalledTimes(1);
  });

  it("Not the version I know opens the version picker for the eaten version; cancel records nothing and leaves the chip unselected (AC-02-36)", async () => {
    const { pickerApi } = setup();
    await click("Wouldn't order");
    await tapChip(VERSION_CHIP);
    const dialog = await picker();
    expect(pickerApi.versions).toHaveBeenCalledWith(DISH);
    await within(dialog).findByRole("button", { name: /Chicken/ });
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" })));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(pickerWrites(pickerApi)).toBe(0);
    expect(chip(VERSION_CHIP).getAttribute("aria-pressed")).toBe("false");
  });

  // Round 2: the chip no longer stays selected after a version pick; the sheet re-asks with that version instead
  // (Q1, coordinator default 2026-12-26; see "re-ask" below).
  it("a confirmed version is stored as the version choice and the picker closes (AC-12-05, AC-04-07)", async () => {
    const { pickerApi } = setup();
    await click("Wouldn't order");
    await tapChip(VERSION_CHIP);
    await act(async () => fireEvent.click(await within(await picker()).findByRole("button", { name: /Chicken/ })));
    expect(pickerApi.pickVersion).toHaveBeenCalledWith(DISH, "pho/chicken");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("[Q4] tapping a selected Has something I don't eat chip deselects it and keeps the skip term (AC-12-08)", async () => {
    const { pickerApi, api } = setup();
    await click("Wouldn't order");
    await tapChip(INGREDIENT_CHIP);
    await act(async () => fireEvent.click(await within(await picker()).findByRole("button", { name: "Cilantro" })));
    expect(chip(INGREDIENT_CHIP).getAttribute("aria-pressed")).toBe("true");
    const writes = pickerWrites(pickerApi);

    await tapChip(INGREDIENT_CHIP);
    expect(chip(INGREDIENT_CHIP).getAttribute("aria-pressed")).toBe("false");
    // No picker opens and nothing takes the term back: the only picker write is still the original pick.
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(pickerWrites(pickerApi)).toBe(writes);
    expect(pickerApi.pickIngredient).toHaveBeenCalledTimes(1);
    // The deselected chip is not a reason of the answer.
    await click("Done");
    expect(api.answer).toHaveBeenCalledWith(MEAL, "wouldnt_order", []);
    expect(pickerWrites(pickerApi)).toBe(writes);
  });

  it("the picker chips never record a reason without a pick: Done with only a cancelled picker stores no picker chip", async () => {
    const { api } = setup();
    await click("Wouldn't order");
    for (const name of [INGREDIENT_CHIP, VERSION_CHIP]) {
      await tapChip(name);
      const dialog = await picker();
      await within(dialog).findAllByRole("button");
      await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" })));
    }
    await click("Done");
    expect(api.answer).toHaveBeenCalledWith(MEAL, "wouldnt_order", []);
  });
});

/**
 * Q1 (coordinator default 2026-12-26, .agent-handoff/282/owner-answers.md; AC-12-05 "re-asks with that version",
 * AC-04-08): after a version is confirmed, the sheet stays open, shows the chosen version's name and asks the answer
 * scale again. The answer is a selection; Done is disabled until one is picked and records it on the chosen version.
 * The first Wouldn't order is never stored. Closing without answering keeps the version choice and records no answer.
 *
 * Interface expected (test writer's proposal; a rename goes through a TCR): `FeedbackApi.answer(mealLogId, answer,
 * reasons, versionId?)`, the fourth argument being the chosen version id.
 */
describe("How was it? re-asks with the chosen version (#282 Q1; AC-12-05, AC-04-08)", () => {
  const tapChip = async (name: string) => {
    await act(async () =>
      fireEvent.click(within(screen.getByRole("group", { name: "What didn't work?" })).getByRole("button", { name })),
    );
  };
  /** The one control for an answer on the re-ask (a radio or a toggle button). */
  const answerControl = (name: string) => {
    const found = [...screen.queryAllByRole("radio", { name }), ...screen.queryAllByRole("button", { name })];
    expect(found, `exactly one "${name}" control on the re-ask`).toHaveLength(1);
    return found[0]!;
  };
  const isDisabled = (el: HTMLElement) =>
    (el as HTMLButtonElement).disabled === true || el.getAttribute("aria-disabled") === "true";

  async function pickChicken() {
    const ctx = setup();
    await click("Wouldn't order");
    await tapChip(VERSION_CHIP);
    await act(async () => fireEvent.click(await within(await screen.findByRole("dialog")).findByRole("button", { name: /Chicken/ })));
    expect(ctx.pickerApi.pickVersion).toHaveBeenCalledWith(DISH, "pho/chicken");
    return ctx;
  }

  it("after a version is confirmed the sheet stays open, names the chosen version and asks the scale again; nothing is stored yet", async () => {
    const { api, onAnswered, view } = await pickChicken();
    expect(screen.queryByRole("dialog")).toBeNull(); // the picker closed
    expect(onAnswered).not.toHaveBeenCalled(); // the How was it? sheet stays open
    expect(api.answer).not.toHaveBeenCalled(); // the first Wouldn't order is not stored
    expect(view.container.textContent ?? "").toMatch(/Chicken/);
    for (const name of ["Crave", "Would order", "Wouldn't order"]) expect(answerControl(name)).toBeTruthy();
  });

  it("Done is disabled until an answer is picked; picking one stores nothing until Done", async () => {
    const { api } = await pickChicken();
    expect(isDisabled(screen.getByRole("button", { name: "Done" })), "Done before an answer").toBe(true);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Done" })));
    expect(api.answer).not.toHaveBeenCalled();

    await act(async () => fireEvent.click(answerControl("Crave")));
    expect(api.answer).not.toHaveBeenCalled();
    expect(isDisabled(screen.getByRole("button", { name: "Done" })), "Done after an answer").toBe(false);
  });

  it.each([
    ["Crave", "crave"],
    ["Would order", "would_order"],
  ] as const)("Done records %s on the chosen version and closes the sheet; the version choice stays", async (label, value) => {
    const { api, pickerApi, onAnswered } = await pickChicken();
    await act(async () => fireEvent.click(answerControl(label)));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Done" })));
    expect(api.answer).toHaveBeenCalledTimes(1);
    expect(api.answer).toHaveBeenCalledWith(MEAL, value, [], "pho/chicken");
    expect(onAnswered).toHaveBeenCalledWith(expect.objectContaining({ answer: value, feedbackId: "fb-1" }));
    expect(pickerApi.undoVersion).not.toHaveBeenCalled();
  });

  it("closing the sheet without answering records no answer and keeps the version choice", async () => {
    const { api, pickerApi, onAnswered, view } = await pickChicken();
    view.unmount(); // the sheet unmounts its content when it closes (recently-eaten.tsx)
    expect(api.answer).not.toHaveBeenCalled();
    expect(onAnswered).not.toHaveBeenCalled();
    expect(pickerApi.undoVersion).not.toHaveBeenCalled();
    expect(pickerApi.pickVersion).toHaveBeenCalledTimes(1);
  });

  // Round 3 (coordinator default 2026-12-26; AC-04-17, S3): Wouldn't order is allowed on the re-ask and is recorded on
  // the chosen version; its reason chips are those of AC-04-07 except "Not the version I know" (no picker loop).
  describe("Wouldn't order on the re-ask (AC-04-17, S3)", () => {
    const reasonsGroup = () => screen.getByRole("group", { name: "What didn't work?" });
    const reask = async () => {
      const ctx = await pickChicken();
      await act(async () => fireEvent.click(answerControl("Wouldn't order")));
      return ctx;
    };

    it("selecting Wouldn't order stores nothing yet, enables Done and shows the reason chips without Not the version I know", async () => {
      const { api } = await reask();
      expect(api.answer).not.toHaveBeenCalled();
      expect(isDisabled(screen.getByRole("button", { name: "Done" })), "Done after Wouldn't order").toBe(false);
      const labels = within(reasonsGroup()).getAllByRole("button").map((b) => b.textContent?.trim());
      expect(labels).toEqual(ALL_CHIPS.map(([l]) => l).filter((l) => l !== VERSION_CHIP));
      expect(within(reasonsGroup()).queryByRole("button", { name: VERSION_CHIP })).toBeNull();
      for (const label of labels) {
        expect(within(reasonsGroup()).getByRole("button", { name: label! }).getAttribute("aria-pressed"), label).toBe("false");
      }
    });

    it("Done with no chip records wouldnt_order on the chosen version; the version choice stays", async () => {
      const { api, pickerApi, onAnswered } = await reask();
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "Done" })));
      expect(api.answer).toHaveBeenCalledTimes(1);
      expect(api.answer).toHaveBeenCalledWith(MEAL, "wouldnt_order", [], "pho/chicken");
      expect(onAnswered).toHaveBeenCalledWith(expect.objectContaining({ answer: "wouldnt_order", feedbackId: "fb-1" }));
      expect(pickerApi.undoVersion).not.toHaveBeenCalled();
      expect(pickerApi.pickVersion).toHaveBeenCalledTimes(1);
    });

    it("Done records the chosen chips in screen order on the chosen version, with the Got it. toast (AC-04-08)", async () => {
      const { api } = await reask();
      for (const label of ["Don't show again", "Too spicy"]) {
        await act(async () => fireEvent.click(within(reasonsGroup()).getByRole("button", { name: label })));
      }
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "Done" })));
      expect(api.answer).toHaveBeenCalledTimes(1);
      expect(api.answer).toHaveBeenCalledWith(MEAL, "wouldnt_order", ["too_spicy", "dont_show"], "pho/chicken");
      expect(toast().textContent).toContain("Got it. We'll show fewer dishes like this.");
    });

    it("no Done on the re-ask ever sends other_version", async () => {
      const { api } = await reask();
      for (const label of CHIPS.map(([l]) => l)) {
        await act(async () => fireEvent.click(within(reasonsGroup()).getByRole("button", { name: label })));
      }
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "Done" })));
      expect(api.answer).toHaveBeenCalledTimes(1);
      const [, answer, reasons, versionId] = api.answer.mock.calls[0] as unknown as [string, string, string[], string];
      expect(answer).toBe("wouldnt_order");
      expect(reasons).not.toContain("other_version");
      expect(versionId).toBe("pho/chicken");
    });
  });

  // Review finding F7 (review-correctness.md #7; AC-04-17 last bullet, AC-04-09, AC-02-36, PRD rule 4): Undo after a
  // re-asked answer reverts both the answer and the version choice, or leaves the user a retry that finishes the job.
  // Form chosen (tests.md): the version choice is undone first and the answer only after that succeeded, so a failed
  // version undo never leaves the answer reverted; the failure toast offers a retry, and the retry repeats only the steps
  // that did not succeed (a second undo of the same choice is refused by the server, tests/db/picker.test.ts).
  describe("[F7] Undo after a re-ask is all-or-nothing, with a retry (AC-04-17, AC-04-09, AC-02-36)", () => {
    const answerCrave = async () => {
      const ctx = await pickChicken();
      await act(async () => fireEvent.click(answerControl("Crave")));
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "Done" })));
      expect(ctx.api.answer).toHaveBeenCalledWith(MEAL, "crave", [], "pho/chicken");
      return ctx;
    };
    const retryButton = async () => {
      const message = await screen.findByText("Couldn't undo. Try again.");
      const box = message.closest("[role=status]") as HTMLElement | null;
      expect(box, "the failure toast").toBeTruthy();
      return within(box!).getByRole("button", { name: /^(Undo|Try again|Retry)$/ });
    };

    it("Undo reverts both the answer and the version choice made in this sheet", async () => {
      const { api, pickerApi, onUndone } = await answerCrave();
      await undo();
      expect(pickerApi.undoVersion).toHaveBeenCalledTimes(1);
      expect(pickerApi.undoVersion).toHaveBeenCalledWith("choice-1");
      expect(api.undo).toHaveBeenCalledTimes(1);
      expect(api.undo).toHaveBeenCalledWith("fb-1");
      expect(onUndone).toHaveBeenCalledTimes(1);
    });

    it("when undoing the version choice fails, the answer is not reverted, and a retry reverts both", async () => {
      const { api, pickerApi, onUndone } = await answerCrave();
      pickerApi.undoVersion.mockRejectedValueOnce(new Error("offline"));
      await undo();
      expect(pickerApi.undoVersion).toHaveBeenCalledTimes(1);
      expect(api.undo, "the answer stays while the version choice is live").not.toHaveBeenCalled();
      expect(onUndone).not.toHaveBeenCalled();

      await act(async () => fireEvent.click(await retryButton()));
      expect(pickerApi.undoVersion).toHaveBeenCalledTimes(2);
      expect(pickerApi.undoVersion).toHaveBeenLastCalledWith("choice-1");
      expect(api.undo).toHaveBeenCalledTimes(1);
      expect(api.undo).toHaveBeenCalledWith("fb-1");
      expect(onUndone).toHaveBeenCalledTimes(1);
    });

    it("when undoing the answer fails after the version choice was undone, a retry reverts the answer and never undoes the choice twice", async () => {
      const { api, pickerApi, onUndone } = await answerCrave();
      api.undo.mockRejectedValueOnce(new Error("offline"));
      await undo();
      expect(onUndone).not.toHaveBeenCalled();

      await act(async () => fireEvent.click(await retryButton()));
      expect(api.undo).toHaveBeenCalledTimes(2);
      expect(api.undo).toHaveBeenLastCalledWith("fb-1");
      expect(pickerApi.undoVersion).toHaveBeenCalledTimes(1);
      expect(onUndone).toHaveBeenCalledTimes(1);
    });

    // Review finding R2-1 (review-correctness.md Round 2; PRD rule 4, AC-04-09, AC-04-17): a step can commit on the
    // server while its response is lost. Its retry is then refused with 404 (the choice is already undone, or no live
    // answer is left). On "Try again", a 404 from a step counts as done, so the flow completes and the toast clears.
    // The 404 is thrown as the API clients throw it (`<url> answered 404`), with `status: 404` as well.
    const notFound = (url: string) => Object.assign(new Error(`${url} answered 404`), { status: 404 });

    it("[R2-1] the version undo committed but its response was lost: the retry's 404 counts as done, the answer is reverted and the toast clears", async () => {
      const { api, pickerApi, onUndone } = await answerCrave();
      pickerApi.undoVersion.mockRejectedValueOnce(new Error("timeout")).mockRejectedValueOnce(notFound("/api/picker/version/undo"));
      await undo();
      expect(api.undo).not.toHaveBeenCalled();

      await act(async () => fireEvent.click(await retryButton()));
      expect(pickerApi.undoVersion).toHaveBeenCalledTimes(2);
      expect(api.undo, "the retry goes on to revert the answer").toHaveBeenCalledTimes(1);
      expect(api.undo).toHaveBeenCalledWith("fb-1");
      expect(onUndone).toHaveBeenCalledTimes(1);
      expect(screen.queryByText("Couldn't undo. Try again."), "the failure toast clears").toBeNull();
    });

    it("[R2-1] the answer undo committed but its response failed: the retry's 404 counts as done, the flow completes and the toast clears", async () => {
      const { api, pickerApi, onUndone } = await answerCrave();
      api.undo.mockRejectedValueOnce(new Error("/api/feedback/undo answered 503")).mockRejectedValueOnce(notFound("/api/feedback/undo"));
      await undo();
      expect(onUndone).not.toHaveBeenCalled();

      await act(async () => fireEvent.click(await retryButton()));
      expect(api.undo).toHaveBeenCalledTimes(2);
      expect(pickerApi.undoVersion).toHaveBeenCalledTimes(1);
      expect(onUndone).toHaveBeenCalledTimes(1);
      expect(screen.queryByText("Couldn't undo. Try again."), "the failure toast clears").toBeNull();
    });
  });
});

/**
 * The answer-button icons (issue #285; DESIGN 6.7; related #233 design review): "Crave" (star), "Would order" (heart),
 * "Wouldn't order" (hand.thumbsdown, destructive text colour), from the UI kit's Icon (Phosphor, regular weight). The
 * icon is decorative: each button keeps its text as its accessible name, and the icon sits inside the button, so the
 * tap target stays the full-width Bordered button (`--spacing-button` high, at least `--spacing-touch`). Real layout
 * (44 x 44, no overlap) is checked in e2e/feedback-answers.spec.ts.
 */
describe("answer-button icons (#285, DESIGN 6.7)", () => {
  const ANSWER_ICONS: readonly [label: string, icon: typeof Star][] = [
    ["Crave", Star],
    ["Would order", Heart],
    ["Wouldn't order", ThumbsDown],
  ];

  /** The `d` of every path an svg draws: the drawing, independent of how the markup is serialised. */
  const drawing = (svg: Element) => [...svg.querySelectorAll("path")].map((p) => p.getAttribute("d"));
  const referenceDrawing = (Phosphor: typeof Star) => {
    const box = document.createElement("div");
    box.innerHTML = renderToStaticMarkup(<Phosphor weight="regular" />);
    return drawing(box.querySelector("svg")!);
  };

  it.each(ANSWER_ICONS)("%s draws its DESIGN 6.7 icon, decorative, and keeps its text as its name", (label, Phosphor) => {
    setup();
    const button = screen.getByRole("button", { name: label });
    const svgs = button.querySelectorAll("svg");
    expect(svgs, `no icon in "${label}"`).toHaveLength(1);
    expect(drawing(svgs[0])).toEqual(referenceDrawing(Phosphor));
    expect(svgs[0].getAttribute("aria-hidden")).toBe("true");
    expect(svgs[0].getAttribute("fill")).toBe("currentColor");
  });

  it("the three icons are different, so the answers are told apart by shape as well as by word", () => {
    setup();
    const drawings = ANSWER_ICONS.map(([label]) => {
      const svg = screen.getByRole("button", { name: label }).querySelector("svg");
      expect(svg, `no icon in "${label}"`).not.toBeNull();
      return JSON.stringify(drawing(svg!));
    });
    expect(new Set(drawings).size).toBe(3);
  });

  it("Wouldn't order's icon takes the destructive text colour of its button (currentColor)", () => {
    setup();
    const button = screen.getByRole("button", { name: "Wouldn't order" });
    expect(button.className).toContain("text-destructive");
    const svg = button.querySelector("svg");
    expect(svg, "no icon in Wouldn't order").not.toBeNull();
    expect(svg!.getAttribute("fill")).toBe("currentColor");
    expect(svg!.getAttribute("class") ?? "").not.toMatch(/\btext-/);
  });

  it("the icons add no tap target: still exactly three full-width Bordered buttons, one per answer", () => {
    setup();
    const buttons = screen.getAllByRole("button");
    expect(buttons.map((b) => b.textContent?.trim())).toEqual(["Crave", "Would order", "Wouldn't order"]);
    for (const b of buttons) {
      expect(b.className).toContain("h-button");
      expect(b.className).toContain("w-full");
      expect(b.querySelectorAll("button, a, [role=button]")).toHaveLength(0);
    }
  });
});
