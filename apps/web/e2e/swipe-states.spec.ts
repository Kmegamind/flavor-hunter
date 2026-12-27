/**
 * Swipe progress, Undo and states (issue #74; docs/features/03-swipe.md AC-03-12, -13, -20, -23, -35 (issue #248);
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

  await page.getByRole("button", { name: "Wouldn't order" }).click();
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
  await page.getByRole("button", { name: "Would order" }).click();
  await expect(page.getByRole("status")).toContainText("Couldn't save that swipe. Try again.");
  await expect(top(page)).toHaveAttribute("data-dish-name", "Oyakodon");
  await expect(top(page)).toBeVisible();
  await expect(progress(page)).toHaveAttribute("aria-valuenow", "0");
  await expect(undo(page)).toHaveAttribute("aria-disabled", "true");

  await expect(page.getByTestId("swipe-log").getByRole("listitem")).toHaveText(["1 would_order button failed"]);

  // Once the card has sprung back, trying again works.
  await expect.poll(() => top(page).evaluate((el) => el.getAnimations().length)).toBe(0);
  await page.getByRole("button", { name: "Would order" }).click();
  await expect(top(page)).toHaveAttribute("data-dish-name", "Stamppot");
  await expect(progress(page)).toHaveAttribute("aria-valuenow", "1");
});

// Issue #329 (AC-03-13; AC-03-38, coordinator default 2026-12-27): `?state=undo-fails` is the plain batch whose first
// Undo request fails once (log "undo {n} failed"); the next one works (log "undo {n}"). The toast's "Try again" re-sends
// the same Undo; until it works, the card and the progress stay where they are.
test("a failed Undo shows a toast with Try again; Try again brings the card back and steps progress back (#329, AC-03-38)", async ({
  page,
}) => {
  await open(page, "undo-fails");
  await page.getByRole("button", { name: "Wouldn't order" }).click();
  await expect(top(page)).toHaveAttribute("data-dish-name", "Stamppot");
  await expect(progress(page)).toHaveAttribute("aria-valuenow", "1");

  await undo(page).click();
  const toast = page.getByRole("status");
  await expect(toast).toContainText("Couldn't");
  await expect(toast.getByRole("button", { name: "Try again" })).toBeVisible();
  await expect(top(page)).toHaveAttribute("data-dish-name", "Stamppot");
  await expect(progress(page)).toHaveAttribute("aria-valuenow", "1");

  await toast.getByRole("button", { name: "Try again" }).click();
  await expect(top(page)).toHaveAttribute("data-dish-name", "Oyakodon");
  await expect(progress(page)).toHaveAttribute("aria-valuenow", "0");
  await expect(undo(page)).toHaveAttribute("aria-disabled", "true");
  await expect(page.getByTestId("swipe-log").getByRole("listitem")).toHaveText([
    "1 wouldnt_order button",
    "undo 1 failed",
    "undo 1",
  ]);
});

// Issue #248: the one-time tip (AC-03-21) is retired 2026-12-23. In the user's first batch ever, faint edge labels sit
// on the card's four edges for the whole batch (AC-03-35; DESIGN 5.8 "Edge labels"). `?state=first-batch` is that batch.
const edgeLabels = (page: Page) => top(page).getByTestId("swipe-edge-label");
const edge = (page: Page, side: string) => top(page).locator(`[data-testid="swipe-edge-label"][data-edge="${side}"]`);

test("first batch: the four labels sit on the card's four edges, inside the card, clear of the content (AC-03-35)", async ({
  page,
}) => {
  await open(page, "first-batch");
  await expect(top(page)).toHaveAttribute("data-dish-name", "Oyakodon");
  await expect(edgeLabels(page)).toHaveCount(4);
  await expect(edge(page, "top")).toHaveText("Crave");
  await expect(edge(page, "right")).toHaveText("Would order");
  await expect(edge(page, "bottom")).toHaveText("No impression");
  await expect(edge(page, "left")).toHaveText("Wouldn't order");
  for (const label of await edgeLabels(page).all()) await expect(label).toBeVisible();

  const card = (await top(page).boundingBox())!;
  const box = async (side: string) => (await edge(page, side).boundingBox())!;
  const [t, r, b, l] = [await box("top"), await box("right"), await box("bottom"), await box("left")];
  // Each sits inside the card, nearest its own edge.
  for (const x of [t, r, b, l]) {
    expect(x.x).toBeGreaterThanOrEqual(card.x - 1);
    expect(x.y).toBeGreaterThanOrEqual(card.y - 1);
    expect(x.x + x.width).toBeLessThanOrEqual(card.x + card.width + 1);
    expect(x.y + x.height).toBeLessThanOrEqual(card.y + card.height + 1);
  }
  expect(t.y - card.y).toBeLessThan(card.height / 8);
  expect(card.y + card.height - (b.y + b.height)).toBeLessThan(card.height / 8);
  expect(l.x - card.x).toBeLessThan(card.width / 8);
  expect(card.x + card.width - (r.x + r.width)).toBeLessThan(card.width / 8);
  // Left and right run vertically (DESIGN 5.8): taller than wide.
  expect(l.height).toBeGreaterThan(l.width);
  expect(r.height).toBeGreaterThan(r.width);

  // The top label never overlaps the Crave star; no label overlaps the dish name.
  const overlaps = (a: typeof t, c: typeof t) =>
    a.x < c.x + c.width && c.x < a.x + a.width && a.y < c.y + c.height && c.y < a.y + a.height;
  const star = (await top(page).getByRole("button", { name: "Crave" }).boundingBox())!;
  expect(overlaps(t, star)).toBe(false);
  const name = (await top(page).locator('[data-part="name"]').first().boundingBox())!;
  for (const x of [t, r, b, l]) expect(overlaps(x, name)).toBe(false);

  // Hidden from screen readers: the buttons carry the same names. No tip, note or tooltip.
  for (const label of await edgeLabels(page).all()) {
    expect(await label.evaluate((el) => !!el.closest('[aria-hidden="true"]'))).toBe(true);
  }
  await expect(tip(page)).toHaveCount(0);
  await expect(page.getByRole("note")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Got it" })).toHaveCount(0);
  await expect(page.locator("[title]")).toHaveCount(0);
});

test("first batch: the edge labels stay on every card of that batch (AC-03-35)", async ({ page }) => {
  await open(page, "first-batch");
  await expect(edgeLabels(page)).toHaveCount(4);
  await page.keyboard.press("ArrowDown");
  await expect(top(page)).toHaveAttribute("data-dish-name", "Stamppot");
  await expect(edgeLabels(page)).toHaveCount(4);
  await top(page).getByRole("button", { name: "Crave" }).click();
  await expect(top(page)).toHaveAttribute("data-dish-name", "Test stew");
  await expect(edgeLabels(page)).toHaveCount(4);
  await undo(page).click();
  await expect(top(page)).toHaveAttribute("data-dish-name", "Stamppot");
  await expect(edgeLabels(page)).toHaveCount(4);
});

test("a later batch has no edge labels and no tip (AC-03-35, AC-03-21 retired)", async ({ page }) => {
  await open(page);
  await expect(top(page)).toHaveAttribute("data-dish-name", "Oyakodon");
  await expect(page.getByTestId("swipe-edge-label")).toHaveCount(0);
  await expect(tip(page)).toHaveCount(0);
  await expect(page.getByRole("note")).toHaveCount(0);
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

    test(`${colorScheme}: first batch and states have no axe violations; screenshots`, async ({ page }, testInfo) => {
      await page.emulateMedia({ colorScheme });
      for (const state of ["first-batch", "out-of-cards", "rules-empty"]) {
        await open(page, state);
        if (state === "first-batch") await expect(edgeLabels(page)).toHaveCount(4);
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
