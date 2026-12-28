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

test.describe("origin kinds (owner decision 2026-12-20, option B)", () => {
  test.use({ deviceScaleFactor: 1 });

  test("a fusion card adds one word, a shared card lists its places, the detail tells the story", async ({ page }) => {
    await page.goto("/dev/card");
    const fusion = page.getByTestId("origin-fusion").locator('[data-part="origin"]');
    await expect(fusion).toHaveText(/United States · Fusion\. Fusion dish\.$/);
    const shared = page.getByTestId("origin-shared").locator('[data-part="origin"]');
    // AC-02-45 (revised 2026-12-28): 3 places show as "A, B and C" when they fit on the line, else "A, B +1"; the
    // screen reader always gets every place (text without aria-hidden parts, as in dish-card.test.tsx).
    const spokenShared = await shared.evaluate((el) => {
      const copy = el.cloneNode(true) as Element;
      copy.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove());
      return (copy.textContent ?? "").replace(/\s+/g, " ").trim();
    });
    expect(spokenShared).toBe("Origin: Eaten across Mexico, United States and Japan");
    const visibleShared = await shared.evaluate((el) => {
      const copy = el.cloneNode(true) as Element;
      copy.querySelectorAll(".sr-only").forEach((n) => n.remove());
      return (copy.textContent ?? "").replace(/\s+/g, " ").trim();
    });
    expect(visibleShared).toMatch(/^Eaten across .+ Mexico, (.+ United States and .+ Japan|.+ United States \+1)$/);
    // Still one line: no taller than a plain place line.
    const plain = (await page.getByTestId("cook-time").locator('[data-part="origin"]').boundingBox())!;
    for (const line of [fusion, shared]) expect((await line.boundingBox())!.height).toBe(plain.height);
    const origin = page.getByTestId("origin-fusion-detail").getByRole("region", { name: "Origin" });
    await expect(origin).toContainText("Fusion · inspired by");
    await expect(origin).toContainText("Food trucks on the West Coast");
  });

  for (const colorScheme of ["light", "dark"] as const) {
    test(`${colorScheme}: fusion card, shared card and Origin block screenshots`, async ({ page }, testInfo) => {
      await page.emulateMedia({ colorScheme });
      await page.goto("/dev/card");
      for (const id of ["origin-fusion", "origin-shared", "origin-fusion-detail"]) {
        const name = `${id}-${colorScheme}`;
        const shot = await page.getByTestId(id).screenshot({ path: testInfo.outputPath(`${name}.png`) });
        await testInfo.attach(name, { body: shot, contentType: "image/png" });
      }
    });
  }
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

test("dish-form icons on /dev/card: Fluent images from /dish-forms/, 55 % of the tile's shorter side, decorative (#285, DESIGN 4.6)", async ({
  page,
}) => {
  await page.goto("/dev/card");
  await expect(page.getByRole("heading", { name: "Dish card", level: 1 })).toBeVisible();
  const images = page.locator('[data-part="tile"] img');
  // The fixture page shows at least one dish with an eat_format (implementer: give a fixture an `eatFormat`).
  expect(await images.count(), "no dish-form icon on /dev/card").toBeGreaterThan(0);
  for (const img of await images.all()) {
    const src = decodeURIComponent((await img.getAttribute("src")) ?? "");
    expect(src).toMatch(/\/dish-forms\/[a-z_]+_flat\.svg/);
    expect(await img.getAttribute("alt")).toBe("");
    // The file loads (it is vendored and served), not a broken image.
    expect(await img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
    const tile = img.locator('xpath=ancestor::*[@data-part="tile"][1]');
    const [t, i] = [(await tile.boundingBox())!, (await img.boundingBox())!];
    const side = Math.min(t.width, t.height) * 0.55;
    expect(Math.abs(i.width - side), `icon width ${i.width} vs 55 % of ${Math.min(t.width, t.height)}`).toBeLessThanOrEqual(1);
    expect(Math.abs(i.height - side), `icon height ${i.height} vs 55 % of ${Math.min(t.width, t.height)}`).toBeLessThanOrEqual(1);
  }
});
