/**
 * Polish A2 (owner, 2026-12-28): the Swipe card body scrolls vertically and only horizontal drags answer
 * (docs/features/03-swipe.md AC-03-40, AC-03-07, AC-03-06 revised). Runs on the dev-only /dev/swipe page (made-up
 * cards, an in-memory Swipe API that lists every answer it receives).
 *
 * A short viewport (375 x 480) makes the first card (Oyakodon: tile, origin, names, description, ingredients, flavour rows, diet
 * tags, safety notes) taller than its space; the default 390 x 844 viewport fits it.
 *
 * Pinned interface (see the A2 tests.md): exactly one element in the top card's subtree (the top card itself or a
 * descendant) has computed `overflow-y` auto or scroll: the card's scroll container. The top card and that container
 * compute `touch-action: pan-y`, so the browser pans vertically and the card's pointer handlers only see horizontal
 * drags.
 */
import { expect, type Page, test } from "@playwright/test";

const top = (page: Page) => page.getByTestId("swipe-top-card");
const log = (page: Page) => page.getByTestId("swipe-log").getByRole("listitem");
const actions = (page: Page) => page.getByRole("group", { name: "Swipe actions" });

async function open(page: Page) {
  await page.goto("/dev/swipe");
  await expect(page.getByTestId("swipe-log")).toHaveAttribute("data-scenario", "");
  await expect(top(page)).toHaveAttribute("data-dish-name", "Oyakodon");
}

/** The card's scroll metrics, read from the one scrolling element in the top card's subtree. */
async function scroller(page: Page) {
  return top(page).evaluate((card) => {
    const all = [card, ...Array.from(card.querySelectorAll<HTMLElement>("*"))];
    const scrolling = all.filter((el) => ["auto", "scroll"].includes(getComputedStyle(el).overflowY));
    const el = scrolling[0] ?? null;
    return {
      count: scrolling.length,
      scrollTop: el?.scrollTop ?? 0,
      scrollHeight: el?.scrollHeight ?? 0,
      clientHeight: el?.clientHeight ?? 0,
      touchAction: el ? getComputedStyle(el).touchAction : null,
      cardTouchAction: getComputedStyle(card).touchAction,
    };
  });
}

/** A real touch scroll gesture (Chromium's synthetic gesture honours touch-action). Negative dy scrolls down. */
async function touchScroll(page: Page, dy: number) {
  const box = (await top(page).boundingBox())!;
  const client = await page.context().newCDPSession(page);
  await client.send("Input.synthesizeScrollGesture", {
    x: Math.round(box.x + box.width / 2),
    y: Math.round(box.y + box.height * 0.6),
    xDistance: 0,
    yDistance: dy,
    gestureSourceType: "touch",
    speed: 600,
    preventFling: true,
  });
  await client.detach();
}

test.describe("a card taller than its space scrolls inside the card (AC-03-40)", () => {
  test.use({ viewport: { width: 375, height: 480 } });

  test("the card has one vertical scroll container with touch-action pan-y, and the content overflows it", async ({
    page,
  }) => {
    await open(page);
    const s = await scroller(page);
    expect(s.count).toBe(1);
    expect(s.cardTouchAction).toBe("pan-y");
    expect(s.touchAction).toBe("pan-y");
    expect(s.scrollHeight).toBeGreaterThan(s.clientHeight);
  });

  test("a touch scroll moves the card body; the page and the action row stay put; nothing is answered", async ({
    page,
  }) => {
    await open(page);
    const rowBefore = (await actions(page).boundingBox())!;
    const cardBefore = (await top(page).boundingBox())!;
    const pageY = await page.evaluate(() => window.scrollY);
    await touchScroll(page, -200);
    await expect.poll(async () => (await scroller(page)).scrollTop).toBeGreaterThan(0);
    const rowAfter = (await actions(page).boundingBox())!;
    expect(rowAfter.y).toBeCloseTo(rowBefore.y, 0);
    const cardAfter = (await top(page).boundingBox())!;
    expect(cardAfter.x).toBeCloseTo(cardBefore.x, 0);
    expect(cardAfter.y).toBeCloseTo(cardBefore.y, 0);
    expect(await page.evaluate(() => window.scrollY)).toBe(pageY);
    await expect(top(page)).toHaveAttribute("data-dish-name", "Oyakodon");
    await expect(page.getByTestId("swipe-label")).toHaveCount(0);
    await expect(log(page)).toHaveCount(0);
  });

  test("a mouse wheel scrolls the card body too, without answering", async ({ page }) => {
    await open(page);
    const box = (await top(page).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 200);
    await expect.poll(async () => (await scroller(page)).scrollTop).toBeGreaterThan(0);
    await expect(top(page)).toHaveAttribute("data-dish-name", "Oyakodon");
    await expect(log(page)).toHaveCount(0);
  });

  test("every part of the card can be reached by scrolling to the end (AC-03-40, AC-03-06)", async ({ page }) => {
    await open(page);
    await top(page).evaluate((card) => {
      const all = [card, ...Array.from(card.querySelectorAll<HTMLElement>("*"))];
      const el = all.find((n) => ["auto", "scroll"].includes(getComputedStyle(n).overflowY));
      if (el) el.scrollTop = el.scrollHeight;
    });
    const article = top(page).getByRole("article", { name: "Oyakodon" });
    const last = article.locator('[data-part="safety-notes"]');
    await expect(last).toBeInViewport();
    const lastBox = (await last.boundingBox())!;
    const cardBox = (await top(page).boundingBox())!;
    expect(lastBox.y + lastBox.height).toBeLessThanOrEqual(cardBox.y + cardBox.height + 1);
  });

  test("a vertical mouse drag past the old thresholds answers nothing, moves nothing and shows no drag label (AC-03-07)", async ({
    page,
  }) => {
    await open(page);
    const box = (await top(page).boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    for (const dy of [-(480 * 0.3), 480 * 0.3]) {
      await page.mouse.move(x, y);
      await page.mouse.down();
      for (let i = 1; i <= 20; i++) {
        await page.mouse.move(x, y + (dy * i) / 20);
        await page.waitForTimeout(16);
      }
      await expect(page.getByTestId("swipe-label")).toHaveCount(0);
      const moving = await top(page).evaluate((el) => getComputedStyle(el).transform);
      expect(moving === "none" || moving === "matrix(1, 0, 0, 1, 0, 0)").toBe(true);
      await page.mouse.up();
      await page.waitForTimeout(300);
    }
    await expect(top(page)).toHaveAttribute("data-dish-name", "Oyakodon");
    await expect(log(page)).toHaveCount(0);
  });

  test("a tap still opens the details, and a horizontal drag still answers (AC-03-15, AC-03-07)", async ({ page }) => {
    await open(page);
    await top(page).click({ position: { x: 40, y: 140 } });
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const box = (await top(page).boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let i = 1; i <= 20; i++) {
      await page.mouse.move(x + (375 * 0.45 * i) / 20, y);
      await page.waitForTimeout(16);
    }
    await page.mouse.up();
    await expect(top(page)).toHaveAttribute("data-dish-name", "Stamppot");
    // The tap logs the detail opening (issue #81), then the drag records its answer.
    await expect(log(page)).toHaveText(["detail 1", "1 would_order gesture"]);
  });

  test("the description is drawn in full: no line clamp at a short viewport (AC-03-06)", async ({ page }) => {
    await open(page);
    const description = top(page).locator('[data-part="description"]');
    await expect(description).toHaveCount(1);
    await expect(description).toHaveCSS("-webkit-line-clamp", "none");
  });
});

test.describe("a card that fits does not scroll (AC-03-40)", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("Oyakodon at 390 x 844: no overflow, so no scrolling and no scroll bar", async ({ page }) => {
    await open(page);
    const s = await scroller(page);
    expect(s.count).toBe(1);
    expect(s.scrollHeight).toBeLessThanOrEqual(s.clientHeight + 1);
    await top(page).hover();
    await page.mouse.wheel(0, 200);
    await page.waitForTimeout(200);
    expect((await scroller(page)).scrollTop).toBe(0);
  });
});
