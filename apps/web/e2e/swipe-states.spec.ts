/**
 * Swipe progress, Undo and states (issue #74; docs/features/03-swipe.md AC-03-12, -13, -20, -21, -23;
 * docs/features/07-dietary-safety.md AC-07-16). Runs on the dev-only /dev/swipe page (the real Swipe screen with
 * made-up cards and an in-memory Swipe API); `?state=` picks the state. The server side of each state (which state
 * applies, and its events) is covered by src/server/swipe/swipe.test.ts.
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

const top = (page: Page) => page.getByTestId("swipe-top-card");
const progress = (page: Page) => page.getByRole("progressbar", { name: "Batch progress" });
const undo = (page: Page) => page.getByRole("button", { name: "Undo" });
const tip = (page: Page) => page.getByRole("note", { name: "How to swipe" });

/** Opens /dev/swipe in a state and waits until the page has read it (after hydration). */
async function open(page: Page, state?: string) {
  await page.goto(state ? `/dev/swipe?state=${state}` : "/dev/swipe");
  await expect(page.getByTestId("swipe-log")).toHaveAttribute("data-scenario", state ?? "");
}

test("progress shows one segment per card, no caption, value \"{n} of {N}\"; Undo is disabled at 0 (AC-03-12, AC-03-13)", async ({
  page,
}) => {
  await open(page);
  await expect(top(page)).toHaveAttribute("data-dish-name", "Oyakodon");
  await expect(progress(page)).toHaveAttribute("aria-valuenow", "0");
  await expect(progress(page).locator("[data-segment]")).toHaveCount(4);
  // AC-03-12 (revised 2026-12-23; #266 round 8): value "{n} of {N}", no visible caption.
  await expect(progress(page)).toHaveAttribute("aria-valuetext", "0 of 4");
  await expect(page.getByText(/Your picks refresh at/)).toHaveCount(0);
  await expect(page.getByText(/^\d+ of \d+$/)).toHaveCount(0);
  await expect(undo(page)).toHaveAttribute("aria-disabled", "true");

  // Undo at 0 does nothing, tapped or from the keyboard.
  await undo(page).click({ force: true });
  await page.keyboard.press("Backspace");
  await expect(top(page)).toHaveAttribute("data-dish-name", "Oyakodon");
  await expect(page.getByTestId("swipe-log").getByRole("listitem")).toHaveCount(0);

  await page.getByRole("button", { name: "Nope" }).click();
  await expect(progress(page)).toHaveAttribute("aria-valuenow", "1");
  await expect(progress(page).locator('[data-segment="done"]')).toHaveCount(1);
  await expect(progress(page)).toHaveAttribute("aria-valuetext", "1 of 4");
  await expect(page.getByText(/Your picks refresh at/)).toHaveCount(0);
  await expect(undo(page)).not.toHaveAttribute("aria-disabled", "true");

  await undo(page).click();
  await expect(top(page)).toHaveAttribute("data-dish-name", "Oyakodon");
  await expect(progress(page)).toHaveAttribute("aria-valuenow", "0");
  await expect(undo(page)).toHaveAttribute("aria-disabled", "true");
});

test("a failed save keeps the card on top and the progress where it was (AC-03-23)", async ({ page }) => {
  await open(page, "save-fails");
  await expect(top(page)).toHaveAttribute("data-dish-name", "Oyakodon");
  await page.getByRole("button", { name: "Want to try" }).click();
  await expect(page.getByRole("status")).toContainText("Couldn't save that swipe. Try again.");
  await expect(top(page)).toHaveAttribute("data-dish-name", "Oyakodon");
  await expect(top(page)).toBeVisible();
  await expect(progress(page)).toHaveAttribute("aria-valuenow", "0");
  await expect(undo(page)).toHaveAttribute("aria-disabled", "true");

  await expect(page.getByTestId("swipe-log").getByRole("listitem")).toHaveText(["1 want button failed"]);

  // Once the card has sprung back, trying again works.
  await expect.poll(() => top(page).evaluate((el) => el.getAnimations().length)).toBe(0);
  await page.getByRole("button", { name: "Want to try" }).click();
  await expect(top(page)).toHaveAttribute("data-dish-name", "Stamppot");
  await expect(progress(page)).toHaveAttribute("aria-valuenow", "1");
});

test("the tip shows on the first visit, goes after the first action and never comes back (AC-03-21)", async ({
  page,
}) => {
  await open(page, "first-visit");
  await expect(tip(page)).toBeVisible();
  await expect(tip(page)).toContainText("Nope");
  await expect(tip(page)).toContainText("Curious");
  await expect(tip(page)).toContainText("Want to try");

  await page.keyboard.press("ArrowLeft");
  await expect(top(page)).toHaveAttribute("data-dish-name", "Stamppot");
  await expect(tip(page)).toHaveCount(0);

  // Undo back to card 1, then a fresh visit: the tip stays away.
  await undo(page).click();
  await expect(top(page)).toHaveAttribute("data-dish-name", "Oyakodon");
  await expect(tip(page)).toHaveCount(0);
  await open(page, "first-visit");
  await expect(top(page)).toHaveAttribute("data-dish-name", "Oyakodon");
  await expect(tip(page)).toHaveCount(0);
});

test("Got it closes the tip for good (AC-03-21)", async ({ page }) => {
  await open(page, "first-visit");
  await page.getByRole("button", { name: "Got it" }).click();
  await expect(tip(page)).toHaveCount(0);
  await page.reload();
  await expect(top(page)).toHaveAttribute("data-dish-name", "Oyakodon");
  await expect(tip(page)).toHaveCount(0);
});

test("out of cards says so and goes back to Today (AC-03-20)", async ({ page }) => {
  await open(page, "out-of-cards");
  await expect(page.getByRole("heading", { name: "You've seen everything for now." })).toBeVisible();
  await expect(page.getByText("New dishes arrive tomorrow.")).toBeVisible();
  await expect(top(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Back to Today" }).click();
  await page.waitForURL((url) => url.pathname !== "/dev/swipe");
});

test("[safety] when the rules leave nothing, the empty state shows and no dish does (AC-07-16)", async ({ page }) => {
  await open(page, "rules-empty");
  await expect(page.getByRole("heading", { name: "Nothing fits all your rules right now" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Review my rules" })).toBeVisible();
  await expect(top(page)).toHaveCount(0);
  await expect(page.getByRole("article")).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Swipe actions" })).toHaveCount(0);
});

test.describe("light and dark", () => {
  for (const colorScheme of ["light", "dark"] as const) {
    test.use({ viewport: { width: 390, height: 844 } });

    test(`${colorScheme}: tip and states have no axe violations; screenshots`, async ({ page }, testInfo) => {
      await page.emulateMedia({ colorScheme });
      for (const state of ["first-visit", "out-of-cards", "rules-empty"]) {
        await open(page, state);
        if (state === "first-visit") await expect(tip(page)).toBeVisible();
        else await expect(page.getByRole("heading").last()).toBeVisible();
        const results = await new AxeBuilder({ page }).withTags(WCAG).analyze();
        expect(results.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
        await page.screenshot({ path: testInfo.outputPath(`swipe-${state}-${colorScheme}.png`) });
        // Each state starts from a fresh first visit.
        await page.evaluate(() => window.localStorage.clear());
      }
    });
  }
});
