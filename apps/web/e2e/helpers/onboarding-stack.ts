/**
 * Onboarding step 5 (issues #330, #250): after "Build my taste" the 10-card stack shows, labelled "Step 5 of 5"
 * (AC-01-24); the 10th answered card opens the batch recap, and its "Done" applies the answers and opens the reveal
 * (AC-01-25, AC-03-17). Shared by every e2e flow that goes through onboarding.
 */
import { expect, type Page } from "@playwright/test";

/** The reveal's large title (AC-01-21): the same with or without a first name. */
export const REVEAL_TITLE = "Your starting dishes";

/** The step-5 progress bar (DESIGN 6.2 "Step 5 progress"). */
export const stepFiveBar = (page: Page) => page.getByRole("progressbar", { name: "Step 5 of 5" });

/**
 * Answers the step-5 stack with "Would order" (each counts toward the 10, so no replacement card is drawn) until the
 * recap shows, or only `count` cards when given. Leaves the recap (or the stack) open. Answers the names of the dishes
 * answered Would order (they join Liked once Done applies them, AC-03-31).
 */
export async function answerOnboardingStack(page: Page, count?: number): Promise<string[]> {
  const answered: string[] = [];
  const bar = stepFiveBar(page);
  const done = page.getByRole("button", { name: "Done" });
  await expect(bar).toBeVisible({ timeout: 15_000 });
  // At most ONBOARDING_CARDS + ONBOARDING_REPLACEMENTS_MAX (13) cards (AC-01-24).
  for (let i = 0; i < (count ?? 13); i += 1) {
    if (await done.isVisible()) break;
    const before = Number(await bar.getAttribute("aria-valuenow"));
    answered.push((await page.getByTestId("swipe-top-card").getAttribute("data-dish-name"))!);
    await page.getByRole("button", { name: "Would order" }).click();
    await expect
      .poll(async () => (await done.isVisible()) || Number(await bar.getAttribute("aria-valuenow")) > before)
      .toBe(true);
  }
  if (count === undefined) await expect(done).toBeVisible();
  return answered;
}

/** Answers the step-5 stack, taps Done on the recap, and waits for the reveal (AC-01-25); never Picks Refreshed. */
export async function finishOnboardingStack(page: Page): Promise<string[]> {
  const answered = await answerOnboardingStack(page);
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("heading", { level: 1, name: REVEAL_TITLE })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Picks refreshed" })).toHaveCount(0);
  return answered;
}

/**
 * For flows whose rules may leave nothing eligible in the local catalog (coordinator default 2026-12-27, #330: then
 * the reveal shows at once): finishes step 5 when it shows, else expects the reveal straight away.
 */
export async function reachReveal(page: Page): Promise<void> {
  const reveal = page.getByRole("heading", { level: 1, name: REVEAL_TITLE });
  await expect(stepFiveBar(page).or(page.getByRole("button", { name: "Show my picks" }))).toBeVisible({ timeout: 15_000 });
  if (await stepFiveBar(page).isVisible()) await finishOnboardingStack(page);
  else await expect(reveal).toBeVisible();
}
