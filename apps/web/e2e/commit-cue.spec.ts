/**
 * The commit cue (issue #234, Swipe part; docs/features/03-swipe.md AC-03-07; DESIGN 5.8 "Commit cue", 7 motion 2):
 * past the commit threshold the matching bottom button grows to 1.1 and back below it returns to 1. Since polish A2
 * (AC-03-07, 2026-12-28) only left and right drags answer: an up or down drag grows nothing, not even the Crave star.
 * Under Reduce Motion nothing scales (the pressed state shows instead).
 *
 * Runs on /dev/swipe (made-up cards, an in-memory Swipe API). Not covered here on purpose: the My Taste tab dot
 * `badge-in` pop (DESIGN 7 motion 12) and `--font-rounded` (4.2.1 rule 7) are not decided (decisions 2026-12-26).
 */
import { expect, type Page, test } from "@playwright/test";

test.use({ viewport: { width: 390, height: 844 } });

const top = (page: Page) => page.getByTestId("swipe-top-card");
const actions = (page: Page) => page.getByRole("group", { name: "Swipe actions" });

/** The largest x-scale of the element or any descendant (the circle inside the button carries the cue). */
const scaleOf = (page: Page, testIdOrName: { button?: string; star?: true }) => {
  const root = testIdOrName.star ? page.getByTestId("swipe-crave-star") : actions(page).getByRole("button", { name: testIdOrName.button! });
  return root.evaluate((el) => {
    const nodes = [el, ...Array.from(el.querySelectorAll("*"))];
    return Math.max(
      ...nodes.map((n) => {
        const style = getComputedStyle(n);
        const scale = style.scale && style.scale !== "none" ? parseFloat(style.scale) : 1;
        const m = new DOMMatrixReadOnly(style.transform === "none" ? undefined : style.transform);
        return Math.round(scale * m.a * 100) / 100;
      }),
    );
  });
};

async function open(page: Page) {
  await page.goto("/dev/swipe");
  await expect(page.getByTestId("swipe-log")).toHaveAttribute("data-scenario", "");
  await expect(top(page)).toHaveAttribute("data-dish-name", "Oyakodon");
}

/** Presses on the card and moves by (dx, dy) in steps, without releasing. */
async function hold(page: Page, dx: number, dy: number) {
  const c = (await top(page).boundingBox())!;
  const x = c.x + c.width / 2;
  const y = c.y + c.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 10; i += 1) await page.mouse.move(x + (dx * i) / 10, y + (dy * i) / 10);
  return { x, y };
}

test("a right drag past the threshold grows Would order to 1.1; back below, it returns to 1 (motion 2)", async ({ page }) => {
  await open(page);
  const { width } = page.viewportSize()!;
  const { x, y } = await hold(page, width * 0.35 + 30, 0);
  await expect.poll(() => scaleOf(page, { button: "Would order" })).toBe(1.1);
  expect(await scaleOf(page, { button: "Wouldn't order" })).toBe(1);
  await page.mouse.move(x + width * 0.1, y);
  await expect.poll(() => scaleOf(page, { button: "Would order" })).toBe(1);
  await page.mouse.move(x, y);
  await page.mouse.up();
});

for (const [dir, sign] of [
  ["up", -1],
  ["down", 1],
] as const) {
  test(`an ${dir} drag past the old threshold grows nothing and records nothing (AC-03-07, polish A2)`, async ({ page }) => {
    await open(page);
    const { height } = page.viewportSize()!;
    await hold(page, 0, sign * (height * 0.25 + 30));
    // Give a cue time to appear if one were drawn.
    await page.waitForTimeout(300);
    expect(await scaleOf(page, { star: true })).toBe(1);
    for (const name of ["Wouldn't order", "No impression", "Would order"]) expect(await scaleOf(page, { button: name })).toBe(1);
    await expect(top(page).getByTestId("swipe-label")).toHaveCount(0);
    await page.mouse.up();
    await page.waitForTimeout(300);
    await expect(top(page)).toHaveAttribute("data-dish-name", "Oyakodon");
    await expect(page.getByTestId("swipe-log").getByRole("listitem")).toHaveCount(0);
  });
}

test("under Reduce Motion nothing scales: the matching button shows its pressed state instead (motion 2)", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await open(page);
  const { width } = page.viewportSize()!;
  const { x, y } = await hold(page, width * 0.35 + 30, 0);
  await expect(actions(page).getByRole("button", { name: "Would order" })).toHaveAttribute("data-pressed", /.*/);
  expect(await scaleOf(page, { button: "Would order" })).toBe(1);
  await page.mouse.move(x, y);
  await page.mouse.up();
});
