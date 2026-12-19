/**
 * Dish card (issue #64, AC-02-14 to AC-02-16, DESIGN 5.7) on the dev-only /dev/card fixture page: an axe scan and a
 * 390 x 844 screenshot in light and dark, and the card's content in a real browser. The page is public and made of
 * fixtures (no sign-in, no database), so these tests need no Supabase stack.
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

test.describe("light and dark", () => {
  // Reference screenshots are 390 x 844 at 1x (DESIGN 10).
  test.use({ deviceScaleFactor: 1 });

  for (const colorScheme of ["light", "dark"] as const) {
    test(`${colorScheme}: no axe violations, screenshot at 390 x 844`, async ({ page }, testInfo) => {
      await page.emulateMedia({ colorScheme });
      await page.goto("/dev/card");
      await expect(page.getByRole("heading", { name: "Dish card", level: 1 })).toBeVisible();
      const { violations } = await new AxeBuilder({ page }).withTags(WCAG).analyze();
      expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);

      expect(page.viewportSize()).toEqual({ width: 390, height: 844 });
      for (const [name, opts] of [
        [`card-${colorScheme}`, {}],
        [`card-full-${colorScheme}`, { fullPage: true }],
      ] as const) {
        const shot = await page.screenshot({ path: testInfo.outputPath(`${name}.png`), ...opts });
        await testInfo.attach(name, { body: shot, contentType: "image/png" });
      }
    });
  }
});

test("the card reads origin, name, native name with lang and the parts in order", async ({ page }) => {
  await page.goto("/dev/card");
  const card = page.getByTestId("cook-time").getByRole("article", { name: "Oyakodon" });
  await expect(card.locator('[data-part="origin"]')).toHaveText(/^Origin: .+ Japan$/);
  await expect(card.locator('[data-part="tag"]')).toHaveText("Taste of home");
  await expect(card.locator('[lang="ja"]')).toHaveCount(1);
  await expect(card.locator('[data-part="meta"]')).toHaveText("25 min · Easy");
  const parts = await card.locator("[data-part]").evaluateAll((els) => els.map((el) => el.getAttribute("data-part")));
  expect(parts).toEqual([
    "tile",
    "origin",
    "tag",
    "name",
    "native-name",
    "description",
    "meta",
    "reason",
    "flavour",
    "diet-tags",
    "actions",
    "swaps",
  ]);
  await expect(card.getByRole("button", { name: "More for Oyakodon" })).toBeVisible();
});

test("meta lines: key-ingredient fallback, findability, and none when the field is empty", async ({ page }) => {
  await page.goto("/dev/card");
  await expect(page.getByTestId("cook-fallback").locator('[data-part="meta"]')).toHaveText("7 key ingredients · Some effort");
  await expect(page.getByTestId("eat-findable").locator('[data-part="meta"]')).toHaveText("Findable");
  await expect(page.getByTestId("eat-no-meta").locator('[data-part="meta"]')).toHaveCount(0);
  // A place with no flag shows the location icon.
  await expect(page.getByTestId("eat-no-meta").locator('[data-part="origin"] svg')).toHaveCount(1);
  await expect(page.locator("main")).not.toContainText(/find a spot|open now|miles|\$/i);
});
