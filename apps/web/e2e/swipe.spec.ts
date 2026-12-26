/**
 * Swipe card stack (issue #73; docs/features/03-swipe.md AC-03-06 to AC-03-10; DESIGN 5.8, 6.5, 7). Runs on the
 * dev-only /dev/swipe page: the real Swipe screen with made-up cards and an in-memory Swipe API that lists every
 * action it receives ("1 nope button"), so buttons, keys and drags can be compared without a Supabase stack.
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

const top = (page: Page) => page.getByTestId("swipe-top-card");
const log = (page: Page) => page.getByTestId("swipe-log").getByRole("listitem");

async function open(page: Page) {
  await page.goto("/dev/swipe");
  await expect(top(page)).toHaveAttribute("data-dish-name", "Oyakodon");
}

/** Drags the top card with the mouse by (dx, dy) in small steps, slow enough not to count as a flick. */
async function drag(page: Page, dx: number, dy: number, { release = true } = {}) {
  const box = (await top(page).boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  const steps = 20;
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(x + (dx * i) / steps, y + (dy * i) / steps);
    await page.waitForTimeout(16);
  }
  await page.waitForTimeout(200);
  if (release) await page.mouse.up();
}

/** Records every value of the top card's data-motion and its animations' keyframes, from now on. */
async function watchMotion(page: Page) {
  await page.evaluate(() => {
    const seen: { motion: string; frames: string[] }[] = [];
    (window as unknown as { __motion: typeof seen }).__motion = seen;
    new MutationObserver((records) => {
      for (const r of records) {
        const el = r.target as HTMLElement;
        const motion = el.getAttribute("data-motion");
        if (r.attributeName !== "data-motion" || !motion) continue;
        requestAnimationFrame(() => {
          const frames = el
            .getAnimations()
            .flatMap((a) => (a.effect as KeyframeEffect).getKeyframes())
            .map((k) => JSON.stringify({ opacity: k.opacity, transform: k.transform }));
          seen.push({ motion, frames });
        });
      }
    }).observe(document.body, { attributes: true, subtree: true, attributeFilter: ["data-motion"] });
  });
}

const motions = (page: Page) =>
  page.evaluate(() => (window as unknown as { __motion: { motion: string; frames: string[] }[] }).__motion);

test("every card shows its diet tags and safety notes (AC-07-14, AC-07-15)", async ({ page }) => {
  await open(page);
  const card = top(page);
  await expect(card.getByRole("list", { name: "Diet" }).getByRole("listitem")).toHaveText(["No pork", "No dairy"]);
  await expect(card.getByText("Check with the cook: dashi is made with fish.")).toBeVisible();

  // The next card is eligible only because the pork can be left out: the ask tag and the note show.
  await page.getByRole("button", { name: "Nope" }).click();
  await expect(card).toHaveAttribute("data-dish-name", "Stamppot");
  await expect(card.getByRole("list", { name: "Diet" }).getByRole("listitem")).toHaveText([
    "Ask without the pork",
    "No dairy",
  ]);
  await expect(card.getByText("Ask for it without the pork.")).toBeVisible();
});

test("the card shows its parts in the Today card's order, with the next card peeking behind (AC-03-06)", async ({
  page,
}) => {
  await open(page);
  const card = top(page).getByRole("article", { name: "Oyakodon" });
  const parts = await card
    .locator("[data-part]:visible")
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-part")));
  expect(parts).toEqual([
    "tile",
    "origin",
    "name",
    "native-name",
    "description",
    "meta",
    "flavour",
    "diet-tags",
    "safety-notes",
  ]);
  await expect(card.locator('[lang="ja"]')).toHaveCount(1);
  await expect(card.getByRole("button")).toHaveCount(0);
  await expect(top(page).getByRole("button", { name: "Details for Oyakodon" })).toBeVisible();
  await expect(page.locator('[data-part="peek"]')).toContainText("Stamppot");
});

test("the three buttons do exactly what the matching swipe does, with 44 px targets (AC-03-08)", async ({ page }) => {
  await open(page);
  const actions = page.getByRole("group", { name: "Swipe actions" });
  const names = await actions
    .getByRole("button")
    .evaluateAll((els) => els.map((el) => el.textContent?.replace(/^\W+/, "")));
  expect(names).toEqual(["Nope", "Curious", "Want to try"]);
  for (const button of await actions.getByRole("button").all()) {
    const box = (await button.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
  }

  await actions.getByRole("button", { name: "Nope" }).click();
  await expect(top(page)).toHaveAttribute("data-dish-name", "Stamppot");
  await actions.getByRole("button", { name: "Curious" }).click();
  await expect(top(page)).toHaveAttribute("data-dish-name", "Test stew");
  await actions.getByRole("button", { name: "Want to try" }).click();
  await expect(top(page)).toHaveAttribute("data-dish-name", "Test pie");
  await expect(log(page)).toHaveText(["1 nope button", "2 curious button", "3 want button"]);
  // AC-03-12 (revised 2026-12-23; #266 round 8): value "{n} of {N}", no visible caption.
  await expect(page.getByRole("progressbar")).toHaveAttribute("aria-valuetext", "3 of 4");
  await expect(page.getByText(/Your picks refresh at/)).toHaveCount(0);
});

test("a fly-off never widens the page", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Want to try" }).click();
  await expect(top(page)).toHaveAttribute("data-dish-name", "Stamppot");
  expect(await page.evaluate(() => window.innerWidth)).toBe(page.viewportSize()!.width);
});

test("drags commit past the thresholds and spring back below them (AC-03-07)", async ({ page }) => {
  await open(page);
  const { width, height } = page.viewportSize()!;

  // Below 35 % of the width: the label shows, then the card springs back and nothing is recorded.
  await drag(page, width * 0.2, 0, { release: false });
  await expect(page.getByTestId("swipe-label")).toHaveText("Want to try");
  await page.mouse.up();
  await expect(page.getByTestId("swipe-label")).toHaveCount(0);
  await expect(top(page)).toHaveAttribute("data-dish-name", "Oyakodon");
  await expect(log(page)).toHaveCount(0);

  await drag(page, -width * 0.45, 0, { release: false });
  await expect(page.getByTestId("swipe-label")).toHaveText("Nope");
  await page.mouse.up();
  await expect(top(page)).toHaveAttribute("data-dish-name", "Stamppot");

  await drag(page, 0, -height * 0.3);
  await expect(top(page)).toHaveAttribute("data-dish-name", "Test stew");
  await drag(page, width * 0.45, 0);
  await expect(top(page)).toHaveAttribute("data-dish-name", "Test pie");
  // A downward drag never commits.
  await drag(page, 0, height * 0.4);
  await expect(top(page)).toHaveAttribute("data-dish-name", "Test pie");
  await expect(log(page)).toHaveText(["1 nope gesture", "2 curious gesture", "3 want gesture"]);
});

test("keys equal swipes: arrows act, Enter opens details, Backspace and Cmd/Ctrl+Z undo (AC-03-09)", async ({
  page,
}) => {
  await open(page);
  await page.keyboard.press("ArrowLeft");
  await expect(top(page)).toHaveAttribute("data-dish-name", "Stamppot");
  await page.keyboard.press("ArrowUp");
  await expect(top(page)).toHaveAttribute("data-dish-name", "Test stew");
  await page.keyboard.press("ArrowRight");
  await expect(top(page)).toHaveAttribute("data-dish-name", "Test pie");

  await page.keyboard.press("Backspace");
  await expect(top(page)).toHaveAttribute("data-dish-name", "Test stew");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(top(page)).toHaveAttribute("data-dish-name", "Stamppot");
  await expect(log(page)).toHaveText(["1 nope keyboard", "2 curious keyboard", "3 want keyboard", "undo 3", "undo 2"]);

  await page.keyboard.press("Enter");
  const sheet = page.getByRole("dialog", { name: "Stamppot" });
  await expect(sheet).toBeVisible();
  // Opening the sheet logs `swipe_detail_opened` (issue #81); while it is open the arrows belong to it and record nothing.
  await page.keyboard.press("ArrowLeft");
  await expect(log(page)).toHaveCount(6);
  await expect(log(page).last()).toHaveText("detail 2");
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
});

test("tapping the card opens its details (AC-03-15 entry point)", async ({ page }) => {
  await open(page);
  await top(page).click();
  await expect(page.getByRole("dialog", { name: "Oyakodon" })).toBeVisible();
  await page.keyboard.press("Escape");
  await top(page).getByRole("button", { name: "Details for Oyakodon" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "Oyakodon" })).toBeVisible();
  // Each opening is logged (`swipe_detail_opened`, issue #81); no swipe is recorded.
  await expect(log(page)).toHaveText(["detail 1", "detail 1"]);
});

test("with motion the card flies off rotated (DESIGN 7 row 1)", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await open(page);
  await watchMotion(page);
  await page.getByRole("button", { name: "Want to try" }).click();
  await expect(top(page)).toHaveAttribute("data-dish-name", "Stamppot");
  const seen = await motions(page);
  expect(seen.map((m) => m.motion)).toEqual(["fly"]);
  expect(seen[0].frames.join(" ")).toMatch(/rotate\(12deg\)/);
});

test("under Reduce Motion the card fades out with no rotation or fly, and the next fades in (AC-03-10)", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await open(page);
  await watchMotion(page);
  await page.getByRole("button", { name: "Want to try" }).click();
  await expect(top(page)).toHaveAttribute("data-dish-name", "Stamppot");
  const seen = await motions(page);
  expect(seen.map((m) => m.motion)).toEqual(["fade"]);
  const frames = seen[0].frames.map((f) => JSON.parse(f) as { opacity?: string; transform?: string });
  expect(frames.map((f) => f.opacity)).toEqual(["1", "0"]);
  expect(frames.every((f) => !f.transform || !/rotate|translate/.test(f.transform))).toBe(true);
  // The next card fades in.
  const fadeIn = await top(page).evaluate((el) =>
    el.getAnimations().flatMap((a) => (a.effect as KeyframeEffect).getKeyframes().map((k) => k.opacity)),
  );
  expect(fadeIn.length === 0 || fadeIn[0] === "0").toBe(true);
});

test.describe("light and dark", () => {
  test.use({ deviceScaleFactor: 1 });

  for (const colorScheme of ["light", "dark"] as const) {
    test(`${colorScheme}: no axe violations, screenshot at 390 x 844`, async ({ page }, testInfo) => {
      await page.emulateMedia({ colorScheme });
      await open(page);
      const { violations } = await new AxeBuilder({ page }).withTags(WCAG).analyze();
      expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
      for (const [name, act] of [
        [`swipe-${colorScheme}`, async () => {}],
        [`swipe-dragging-${colorScheme}`, () => drag(page, 120, -20, { release: false })],
      ] as const) {
        await act();
        const shot = await page.screenshot({ path: testInfo.outputPath(`${name}.png`) });
        await testInfo.attach(name, { body: shot, contentType: "image/png" });
      }
      await page.mouse.up();
    });
  }
});
