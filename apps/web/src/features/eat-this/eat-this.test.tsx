// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Activity } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider, TOAST_DURATION_MS } from "../../ui";
import { hideTabBadge, liveTabBadges } from "../../lib/tab-badge";

import { newIdempotencyKey, type EatThisApi, type EatThisResponse } from "./api";
import { EatThisButton } from "./eat-this-button";
import { EatThisProvider } from "./eat-this-state";

const DISH = { dishId: "EA-JP-001/ref", name: "Test Noodles" };
const MEAL_ID = "00000000-0000-4000-b000-000000000001";

function result(over: Partial<EatThisResponse> = {}): EatThisResponse {
  return {
    mealLogId: MEAL_ID,
    dishId: DISH.dishId,
    newStamp: true,
    firstStamp: false,
    firstForPlace: false,
    place: { iso2: "JP", displayName: "Japan", flag: "\u{1F1EF}\u{1F1F5}" },
    levelUp: null,
    ...over,
  };
}

/** A fake API whose calls resolve only when the test says so. */
function fakeApi(today: { mealLogId: string; dishId: string }[] = []) {
  const calls: { eat: unknown[]; undo: string[]; since: string[] } = { eat: [], undo: [], since: [] };
  let eatAnswer: () => Promise<EatThisResponse> = async () => result();
  let undoAnswer: () => Promise<void> = async () => {};
  const api: EatThisApi = {
    async eat(body) {
      calls.eat.push(body);
      return eatAnswer();
    },
    async undo(mealLogId) {
      calls.undo.push(mealLogId);
      return undoAnswer();
    },
    async todaysMeals(since) {
      calls.since.push(since.toISOString());
      return today;
    },
  };
  return {
    api,
    calls,
    answerEat: (fn: () => Promise<EatThisResponse>) => void (eatAnswer = fn),
    answerUndo: (fn: () => Promise<void>) => void (undoAnswer = fn),
  };
}

const NOW = new Date(2026, 11, 19, 12, 30); // local time

async function setup(fake = fakeApi()) {
  render(
    <ToastProvider>
      <EatThisProvider api={fake.api} now={() => NOW}>
        <EatThisButton dish={DISH} source="today" />
      </EatThisProvider>
    </ToastProvider>,
  );
  await act(async () => {});
  return fake;
}

const button = () => screen.getByRole("button", { name: /^Eat(ing)? this$/ });
const tap = async () => {
  await act(async () => void fireEvent.click(button()));
};
const advance = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

let vibrate: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vibrate = vi.fn(() => true);
  Object.defineProperty(navigator, "vibrate", { value: vibrate, configurable: true });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  hideTabBadge("my-taste");
});

describe("Eat this (AC-02-23)", () => {
  it("turns into a disabled 'Eating this' at once, before the server answers", async () => {
    const fake = await setup();
    let release!: (r: EatThisResponse) => void;
    fake.answerEat(() => new Promise((resolve) => (release = resolve)));
    await tap();
    expect(button().textContent).toBe("Eating this");
    expect(button().getAttribute("aria-disabled")).toBe("true");
    expect(screen.queryByText(/Stamped!/)).toBeNull(); // no stamp shown before it is saved
    await act(async () => release(result()));
    expect(screen.getByText("Stamped! Test Noodles added to your Passport.")).toBeTruthy();
    expect(button().getAttribute("aria-disabled")).toBe("true");
  });

  it("shows the Matcha done state with a check only once the meal is saved, not while saving (DESIGN 5.2, C15)", async () => {
    const fake = await setup();
    let release!: (r: EatThisResponse) => void;
    fake.answerEat(() => new Promise((resolve) => (release = resolve)));
    await tap();
    expect(button().getAttribute("data-state")).toBeNull();
    expect(button().className).not.toContain("bg-matcha");
    await act(async () => release(result()));
    expect(button().getAttribute("data-state")).toBe("done");
    expect(button().className).toContain("bg-matcha");
    expect(button().querySelector("svg")).not.toBeNull();
    expect(button().textContent).toBe("Eating this");
  });

  it("a dish eaten earlier today shows the done state", async () => {
    await setup(fakeApi([{ mealLogId: MEAL_ID, dishId: DISH.dishId }]));
    expect(button().getAttribute("data-state")).toBe("done");
  });

  it("sends the dish, the source and the Today context", async () => {
    const fake = fakeApi();
    render(
      <ToastProvider>
        <EatThisProvider api={fake.api} now={() => NOW}>
          <EatThisButton
            dish={DISH}
            source="today"
            today={{ segment: "eat", slot: 5, isHomePick: false, tag: "new_for_you", swapped: null }}
          />
        </EatThisProvider>
      </ToastProvider>,
    );
    await act(async () => {});
    await tap();
    expect(fake.calls.eat).toHaveLength(1);
    expect(fake.calls.eat[0]).toMatchObject({
      dishId: DISH.dishId,
      source: "today",
      today: { segment: "eat", slot: 5, isHomePick: false, tag: "new_for_you", swapped: null },
    });
    expect(typeof (fake.calls.eat[0] as { today: { secondsSinceTodayOpen: number } }).today.secondsSinceTodayOpen).toBe(
      "number",
    );
  });

  it("a second tap while saving or eaten sends nothing", async () => {
    const fake = await setup();
    await tap();
    await tap();
    expect(fake.calls.eat).toHaveLength(1);
  });

  it("an unexpected answer for today's meals counts as none and never throws", async () => {
    for (const answer of [undefined, null, { meals: "x" }, [null, { dishId: 7 }]]) {
      const fake = fakeApi();
      fake.api.todaysMeals = async () => answer as never;
      await setup(fake);
      expect(button().textContent).toBe("Eat this");
      cleanup();
    }
  });

  it("stays 'Eating this' for a dish already eaten since the local day started", async () => {
    const fake = await setup(fakeApi([{ mealLogId: MEAL_ID, dishId: DISH.dishId }]));
    expect(fake.calls.since).toEqual([new Date(2026, 11, 19, 0, 0).toISOString()]);
    expect(button().textContent).toBe("Eating this");
    expect(button().getAttribute("aria-disabled")).toBe("true");
  });

  it("names the place for the first stamp from a place (AC-06-04)", async () => {
    const fake = await setup();
    fake.answerEat(async () => result({ firstForPlace: true }));
    await tap();
    expect(screen.getByText("Stamped! \u{1F1EF}\u{1F1F5} First stamp from Japan.")).toBeTruthy();
  });

  it("a saved meal plays the 30 ms Eat this haptic (DESIGN 7, A23); a new stamp turns on the My Taste badge (AC-06-05)", async () => {
    await setup();
    await tap();
    expect(vibrate.mock.calls).toEqual([[30]]);
    expect(liveTabBadges()).toContain("my-taste");
  });

  it("a repeat meal adds no stamp: the Eat this haptic only, no badge", async () => {
    const fake = await setup();
    fake.answerEat(async () => result({ newStamp: false }));
    await tap();
    expect(vibrate.mock.calls).toEqual([[30]]);
    expect(liveTabBadges()).not.toContain("my-taste");
    expect(screen.getByText("Stamped! Test Noodles added to your Passport.")).toBeTruthy();
  });
});

describe("before today's meals are read (issue 212)", () => {
  /** A fake API whose read of today's meals answers only when the test says so. */
  function slowRead() {
    const fake = fakeApi();
    let answer!: (meals: { mealLogId: string; dishId: string }[]) => void;
    fake.api.todaysMeals = () => new Promise((resolve) => (answer = resolve));
    return { fake, answer: (meals: { mealLogId: string; dishId: string }[]) => act(async () => answer(meals)) };
  }

  it("a tap on a dish already eaten today logs no second meal", async () => {
    const { fake, answer } = slowRead();
    await setup(fake);
    await tap();
    expect(button().textContent).toBe("Eating this");
    await answer([{ mealLogId: MEAL_ID, dishId: DISH.dishId }]);
    expect(fake.calls.eat).toHaveLength(0);
    expect(screen.queryByText(/Stamped!/)).toBeNull();
    expect(button().textContent).toBe("Eating this");
    expect(button().getAttribute("aria-disabled")).toBe("true");
  });

  it("a tap on a dish not eaten today is logged once the read answers", async () => {
    const { fake, answer } = slowRead();
    await setup(fake);
    await tap();
    expect(fake.calls.eat).toHaveLength(0);
    await answer([]);
    expect(fake.calls.eat).toHaveLength(1);
    expect(screen.getByText("Stamped! Test Noodles added to your Passport.")).toBeTruthy();
  });

  it("a screen the router kept hidden reads today's meals again when it shows (a meal eaten on another screen)", async () => {
    const fake = fakeApi();
    const screenOf = (mode: "visible" | "hidden") => (
      <ToastProvider>
        <Activity mode={mode}>
          <EatThisProvider api={fake.api} now={() => NOW}>
            <EatThisButton dish={DISH} source="today" />
          </EatThisProvider>
        </Activity>
      </ToastProvider>
    );
    const { rerender } = render(screenOf("visible"));
    await act(async () => {});
    expect(button().textContent).toBe("Eat this");
    await act(async () => rerender(screenOf("hidden")));
    fake.api.todaysMeals = async () => [{ mealLogId: MEAL_ID, dishId: DISH.dishId }];
    await act(async () => rerender(screenOf("visible")));
    expect(button().textContent).toBe("Eating this");
  });

  it("a failed read lets a waiting tap through: the server still logs it", async () => {
    const fake = fakeApi();
    let fail!: () => void;
    fake.api.todaysMeals = () => new Promise((_, reject) => (fail = () => reject(new TypeError("offline"))));
    await setup(fake);
    await tap();
    await act(async () => fail());
    expect(fake.calls.eat).toHaveLength(1);
  });
});

describe("Undo (AC-02-24)", () => {
  it("undoes the meal and returns the button to 'Eat this'", async () => {
    const fake = await setup();
    await tap();
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Undo" })));
    expect(fake.calls.undo).toEqual([MEAL_ID]);
    expect(button().textContent).toBe("Eat this");
    expect(button().getAttribute("aria-disabled")).toBeNull();
    expect(liveTabBadges()).not.toContain("my-taste");
  });

  it("a failed undo keeps the meal and says so", async () => {
    const fake = await setup();
    await tap();
    fake.answerUndo(() => Promise.reject(new TypeError("offline")));
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Undo" })));
    expect(button().textContent).toBe("Eating this");
    expect(screen.getByText("Couldn't undo. Try again.")).toBeTruthy();
  });
});

describe("network failure (AC-02-25)", () => {
  it("returns the button to 'Eat this', says Couldn't save, and shows no stamp", async () => {
    const fake = await setup();
    fake.answerEat(() => Promise.reject(new TypeError("Failed to fetch")));
    await tap();
    expect(button().textContent).toBe("Eat this");
    expect(button().getAttribute("aria-disabled")).toBeNull();
    expect(screen.getByText("Couldn't save. Try again.")).toBeTruthy();
    expect(screen.queryByText(/Stamped!/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    expect(vibrate).not.toHaveBeenCalled();
    expect(liveTabBadges()).not.toContain("my-taste");
  });
});

describe("idempotency key (issue #193)", () => {
  const UUID_V4 = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;
  const keys = (fake: ReturnType<typeof fakeApi>) =>
    fake.calls.eat.map((b) => (b as { idempotencyKey: string }).idempotencyKey);

  it("each tap sends a random uuid key with nothing else inside it", async () => {
    const fake = await setup();
    await tap();
    const [key] = keys(fake);
    expect(key).toMatch(UUID_V4);
    expect(key).not.toContain(DISH.dishId);
  });

  it("the retry after a failed save reuses the tap's key", async () => {
    const fake = await setup();
    fake.answerEat(() => Promise.reject(new TypeError("Failed to fetch")));
    await tap();
    expect(screen.getByText("Couldn't save. Try again.")).toBeTruthy();
    fake.answerEat(async () => result());
    await tap();
    expect(fake.calls.eat).toHaveLength(2);
    expect(keys(fake)[0]).toMatch(UUID_V4);
    expect(keys(fake)[1]).toBe(keys(fake)[0]);
    expect(button().textContent).toBe("Eating this");
  });

  it("builds the same kind of key without crypto.randomUUID (a page served over plain http)", () => {
    const real = globalThis.crypto;
    vi.stubGlobal("crypto", { getRandomValues: <T extends ArrayBufferView>(a: T) => real.getRandomValues(a as never) as T });
    try {
      const a = newIdempotencyKey();
      expect(a).toMatch(UUID_V4);
      expect(newIdempotencyKey()).not.toBe(a);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("a new tap after Undo sends a new key", async () => {
    const fake = await setup();
    await tap();
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Undo" })));
    await tap();
    expect(fake.calls.eat).toHaveLength(2);
    expect(keys(fake)[1]).toMatch(UUID_V4);
    expect(keys(fake)[1]).not.toBe(keys(fake)[0]);
  });
});

describe("level up (AC-06-15)", () => {
  it("the level toast follows the stamp toast, one at a time", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fake = await setup();
    fake.answerEat(async () => result({ firstForPlace: true, levelUp: { level: 2, name: "Taster" } }));
    await tap();
    expect(screen.getByText("Stamped! \u{1F1EF}\u{1F1F5} First stamp from Japan.")).toBeTruthy();
    expect(screen.queryByText("You're now a Taster.")).toBeNull();
    advance(TOAST_DURATION_MS);
    expect(screen.queryByText(/Stamped!/)).toBeNull();
    expect(screen.getByText("You're now a Taster.")).toBeTruthy();
  });

  it("Undo on the stamp toast also drops the level toast", async () => {
    const fake = await setup();
    fake.answerEat(async () => result({ levelUp: { level: 2, name: "Taster" } }));
    await tap();
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Undo" })));
    expect(screen.queryByText("You're now a Taster.")).toBeNull();
  });
});
