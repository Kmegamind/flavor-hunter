/**
 * UI kit (issue #35, DESIGN section 5) on the dev-only /dev/ui page: an axe scan in light and dark with every
 * component on screen and with the sheet and a toast open, plus the keyboard and Undo paths in a real browser.
 * The page is public (no sign-in), so these tests need no Supabase stack.
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

async function expectNoAxeViolations(page: Page) {
  // The toast and sheet fade in (CSS transitions): scanning mid-fade reports a false colour-contrast failure.
  // Only transitions are awaited; the placeholder shimmer is an endless animation.
  await page.waitForFunction(() =>
    document.getAnimations().every((a) => !(a instanceof CSSTransition) || a.playState !== "running"),
  );
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

for (const colorScheme of ["light", "dark"] as const) {
  test.describe(`${colorScheme} mode`, () => {
    test.use({ colorScheme });

    test("the kit page has no axe violations", async ({ page }) => {
      await page.goto("/dev/ui");
      await expect(page.getByRole("heading", { name: "UI kit", level: 1 })).toBeVisible();
      await expectNoAxeViolations(page);
    });

    test("an open sheet and a toast have no axe violations", async ({ page }) => {
      await page.goto("/dev/ui");
      await page.getByRole("button", { name: "Show toast with Undo" }).click();
      await expect(page.getByRole("status")).toContainText("Removed Mapo tofu from Loved");
      await expectNoAxeViolations(page);

      await page.getByRole("button", { name: "Open medium sheet" }).click();
      await expect(page.getByRole("dialog", { name: "Why not this one?" })).toBeVisible();
      await expectNoAxeViolations(page);
    });
  });
}

test("the segmented control moves with the arrow keys", async ({ page }) => {
  await page.goto("/dev/ui");
  await page.getByRole("radio", { name: "Cook at home" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByTestId("segment-value")).toHaveText("out");
  await expect(page.getByRole("radio", { name: "Eat out" })).toBeFocused();
  await expect(page.getByRole("radio", { name: "Cook at home" })).toHaveAttribute("aria-checked", "false");
  await page.keyboard.press("ArrowRight");
  await expect(page.getByTestId("segment-value")).toHaveText("cook");
});

test("the sheet traps focus, Escape closes it and focus returns to the trigger", async ({ page }) => {
  await page.goto("/dev/ui");
  const trigger = page.getByRole("button", { name: "Open medium sheet" });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "Why not this one?" });
  await expect(dialog).toBeVisible();
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press(i % 2 ? "Shift+Tab" : "Tab");
    expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
});

test("the grabber switches detents and Done closes the sheet", async ({ page }) => {
  await page.goto("/dev/ui");
  await page.getByRole("button", { name: "Open medium sheet" }).click();
  const dialog = page.getByRole("dialog");
  const medium = (await dialog.boundingBox())!.height;
  await page.getByRole("button", { name: "Expand sheet" }).click();
  await expect(dialog).toHaveAttribute("data-detent", "large");
  await expect.poll(async () => (await dialog.boundingBox())!.height).toBeGreaterThan(medium * 1.5);
  await page.getByRole("button", { name: "Done" }).click();
  await expect(dialog).toBeHidden();
});

test("Undo on a toast runs once; queued toasts show one at a time", async ({ page }) => {
  await page.goto("/dev/ui");
  await page.getByRole("button", { name: "Show toast with Undo" }).click();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.getByTestId("undo-count")).toHaveText("1");
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toBeHidden();

  await page.getByRole("button", { name: "Queue two toasts" }).click();
  const status = page.getByRole("status");
  await expect(status).toContainText("Stamped!");
  await expect(status).not.toContainText("Copied");
  await expect(status).toContainText("Copied", { timeout: 8000 });
  await expect(status).not.toContainText("Stamped!");
});

test("the error state's Try again calls back", async ({ page }) => {
  await page.goto("/dev/ui");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByTestId("retry-count")).toHaveText("1");
});
