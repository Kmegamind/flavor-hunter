/**
 * Swipe detail sheet (issue #81; docs/features/03-swipe.md AC-03-15, AC-03-16; DESIGN 5.7, 6.5). Runs on the dev-only
 * /dev/swipe page: the real Swipe screen with made-up cards, an in-memory Swipe API and an in-memory Eat this API that
 * list what they receive ("1 eat sheet", "meal DEV-1 swipe", "undo meal", "detail 1"). The server side of Eat this
 * (meal log, stamp, undo) is covered by eat-this.spec.ts and tests/db/passport.test.ts; this spec checks that the
 * sheet runs that same flow.
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

const top = (page: Page) => page.getByTestId("swipe-top-card");
const log = (page: Page) => page.getByTestId("swipe-log").getByRole("listitem");
const sheet = (page: Page, name = "Oyakodon") => page.getByRole("dialog", { name });

async function openSheet(page: Page) {
  await page.goto("/dev/swipe");
  await expect(top(page)).toHaveAttribute("data-dish-name", "Oyakodon");
  await top(page).click();
  await expect(sheet(page)).toBeVisible();
}

test("a tap on the card opens the detail sheet with the card, What goes in and the actions (AC-03-15)", async ({ page }) => {
  await openSheet(page);
  const s = sheet(page);
  const card = s.getByRole("article", { name: "Oyakodon" });
  await expect(card).toBeVisible();
  // [safety] The diet tags and the safety note stay on the card in the sheet (AC-07-14, AC-07-15).
  await expect(card.getByRole("list", { name: "Diet" }).getByRole("listitem")).toHaveText(["No pork", "No dairy"]);
  await expect(card.getByText("Check with the cook: dashi is made with fish.")).toBeVisible();
  // The full description: no line clamp in the sheet.
  await expect(card.locator('[data-part="description"]')).toHaveCSS("-webkit-line-clamp", "none");

  const goesIn = s.getByRole("region", { name: "What goes in" });
  await expect(goesIn.getByRole("list", { name: "Base" }).getByRole("listitem")).toHaveText(["Soy sauce,", "Dashi"]);
  await expect(goesIn.getByRole("list", { name: "Main" }).getByRole("listitem")).toHaveText(["Chicken,", "Egg,", "Rice"]);
  await expect(goesIn.getByRole("list", { name: "Finish" }).getByRole("listitem")).toHaveText(["Mitsuba (optional)"]);

  const actions = s.getByRole("group", { name: "Swipe actions" });
  await expect(actions.getByRole("button")).toHaveCount(3);
  await expect(s.getByRole("button", { name: "I'm eating this now" })).toBeVisible();
  await expect(log(page)).toHaveText(["detail 1"]);
});

test("I'm eating this now fills the progress segment, stamps and offers Undo (AC-03-16)", async ({ page }) => {
  await openSheet(page);
  await expect(page.locator('[data-segment="done"]')).toHaveCount(0);
  await sheet(page).getByRole("button", { name: "I'm eating this now" }).click();

  await expect(sheet(page)).toHaveCount(0);
  await expect(page.locator('[data-segment="done"]')).toHaveCount(1);
  // AC-03-12 (revised 2026-12-23; #266 round 8): value "{n} of {N}", no visible caption.
  await expect(page.getByRole("progressbar")).toHaveAttribute("aria-valuetext", "1 of 4");
  await expect(page.getByText(/Your picks refresh at/)).toHaveCount(0);
  await expect(top(page)).toHaveAttribute("data-dish-name", "Stamppot");
  // The card's action is `eat` from the sheet, then the shared Eat this flow logs the meal with source swipe.
  await expect(log(page)).toHaveText(["detail 1", "1 eat sheet", "meal DEV-1 swipe"]);

  const toast = page.getByRole("status");
  await expect(toast).toContainText("Stamped! Oyakodon added to your Passport.");
  await toast.getByRole("button", { name: "Undo" }).click();
  await expect(log(page)).toHaveText(["detail 1", "1 eat sheet", "meal DEV-1 swipe", "undo meal"]);
});

test("Enter opens the sheet, and an action button there is the card's swipe from the sheet (AC-03-09, AC-03-15)", async ({
  page,
}) => {
  await page.goto("/dev/swipe");
  await expect(top(page)).toHaveAttribute("data-dish-name", "Oyakodon");
  await page.keyboard.press("Enter");
  await expect(sheet(page)).toBeVisible();
  // Issue #248: the sheet carries the four answers (AC-03-15, AC-03-08).
  for (const name of ["Crave", "Would order", "Wouldn't order", "No impression"]) {
    await expect(sheet(page).getByRole("button", { name, exact: true })).toBeVisible();
  }
  await sheet(page).getByRole("group", { name: "Swipe actions" }).getByRole("button", { name: "No impression" }).click();
  await expect(sheet(page)).toHaveCount(0);
  await expect(top(page)).toHaveAttribute("data-dish-name", "Stamppot");
  await expect(log(page)).toHaveText(["detail 1", "1 no_impression sheet"]);
});

test.describe("light and dark", () => {
  test.use({ deviceScaleFactor: 1 });

  for (const colorScheme of ["light", "dark"] as const) {
    test(`${colorScheme}: detail sheet has no axe violations, screenshot at 390 x 844`, async ({ page }, testInfo) => {
      await page.emulateMedia({ colorScheme });
      await openSheet(page);
      // Let the sheet's slide-in finish before checking contrast and taking the picture.
      await page.waitForTimeout(500);
      const { violations } = await new AxeBuilder({ page }).include('[role="dialog"]').withTags(WCAG).analyze();
      expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
      const name = `swipe-detail-${colorScheme}`;
      const shot = await page.screenshot({ path: testInfo.outputPath(`${name}.png`) });
      await testInfo.attach(name, { body: shot, contentType: "image/png" });

      // Large detent, scrolled to What goes in.
      await sheet(page).getByRole("button", { name: "Expand sheet" }).click();
      await page.waitForTimeout(500);
      await sheet(page).getByRole("region", { name: "What goes in" }).scrollIntoViewIfNeeded();
      const large = `swipe-detail-large-${colorScheme}`;
      const shotLarge = await page.screenshot({ path: testInfo.outputPath(`${large}.png`) });
      await testInfo.attach(large, { body: shotLarge, contentType: "image/png" });
    });
  }
});
