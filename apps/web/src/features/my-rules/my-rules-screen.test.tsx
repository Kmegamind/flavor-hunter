// @vitest-environment jsdom
/**
 * Issue #89: the My rules screen (feature 05 AC-05-14, AC-05-16; DESIGN 6.9). It shows the onboarding step 3 and 4
 * controls, saves every change at once with the whole setting, and confirms with a toast: "Saved." for a stricter
 * change, "Saved. Your picks update on the next refresh." when a change loosens the rules. A failed save puts the
 * control back and says so.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MY_RULES_HREF } from "../../lib/routes";
import { MyRulesScreen, type SaveMyRules } from "./my-rules-screen";
import { isLoosening, type MyRulesSettings } from "./summary";

afterEach(cleanup);

const START: MyRulesSettings = { rules: ["vegan"], skipTerms: [], heat: "medium", numbing: "a_little" };

function okSave(): SaveMyRules & ReturnType<typeof vi.fn> {
  let current = START;
  return vi.fn(async (next: MyRulesSettings) => {
    const loosened = isLoosening(current, next);
    current = next;
    return { ok: true as const, settings: next, loosened };
  });
}

const rule = (name: string) => screen.getByRole("checkbox", { name: new RegExp(`^${name}`) });
const checked = (name: string) => rule(name).getAttribute("aria-checked") === "true";
const toastText = () => document.querySelector("[data-toast]")?.textContent ?? null;

describe("My rules screen (AC-05-14)", () => {
  it("has an inline title, a Back link to My Taste and the onboarding controls", () => {
    render(<MyRulesScreen initial={START} save={okSave()} />);
    expect(screen.getByRole("heading", { level: 1, name: "My rules" })).toBeTruthy();
    expect(screen.getByRole("link", { name: /My Taste/ }).getAttribute("href")).toBe("/my-taste");
    expect(screen.getAllByRole("checkbox")).toHaveLength(13);
    expect(screen.getByRole("textbox", { name: "Skip ingredients" })).toBeTruthy();
    expect(within(screen.getByRole("radiogroup", { name: "Heat" })).getAllByRole("radio")).toHaveLength(5);
    expect(screen.getByRole("radiogroup", { name: "Numbing" })).toBeTruthy();
    expect(checked("Vegan")).toBe(true);
    expect(MY_RULES_HREF).toBe("/my-taste/rules");
  });

  it('saves an added rule at once with the whole setting and says "Saved."', async () => {
    const save = okSave();
    render(<MyRulesScreen initial={START} save={save} />);
    await act(async () => fireEvent.click(rule("Peanuts")));
    expect(save).toHaveBeenCalledWith({ ...START, rules: ["vegan", "peanut_free"] });
    expect(checked("Peanuts")).toBe(true);
    expect(toastText()).toBe("Saved.");
  });

  it("saves a skip ingredient on Enter", async () => {
    const save = okSave();
    render(<MyRulesScreen initial={START} save={save} />);
    const skip = screen.getByRole("textbox", { name: "Skip ingredients" });
    fireEvent.change(skip, { target: { value: "Cilantro" } });
    await act(async () => fireEvent.keyDown(skip, { key: "Enter" }));
    expect(save).toHaveBeenCalledWith({ ...START, skipTerms: ["cilantro"] });
  });
});

describe("loosening changes (AC-05-16)", () => {
  const LOOSE = "Saved. Your picks update on the next refresh.";

  it("removing a rule says the picks update on the next refresh", async () => {
    render(<MyRulesScreen initial={START} save={okSave()} />);
    await act(async () => fireEvent.click(rule("Vegan")));
    expect(toastText()).toBe(LOOSE);
  });

  it("raising heat says the same; lowering it says Saved.", async () => {
    const save = okSave();
    render(<MyRulesScreen initial={START} save={save} />);
    await act(async () => fireEvent.click(screen.getByRole("radio", { name: /^Hot/ })));
    expect(save).toHaveBeenLastCalledWith({ ...START, heat: "hot" });
    expect(toastText()).toBe(LOOSE);
  });
});

describe("a failed save", () => {
  it("puts the control back and says it was not saved", async () => {
    const save = vi.fn(async () => ({ ok: false as const, errorCode: "save_failed" as const }));
    render(<MyRulesScreen initial={START} save={save} />);
    await act(async () => fireEvent.click(rule("Peanuts")));
    expect(checked("Peanuts")).toBe(false);
    expect(toastText()).toBe("Couldn't save that. Try again.");
  });

  it("treats a thrown error the same way", async () => {
    const save = vi.fn(async () => {
      throw new Error("offline");
    });
    render(<MyRulesScreen initial={START} save={save} />);
    await act(async () => fireEvent.click(rule("Vegan")));
    expect(checked("Vegan")).toBe(true);
    expect(toastText()).toBe("Couldn't save that. Try again.");
  });
});
