import { expect, test, type Page } from "@playwright/test";

/**
 * Push/pop navigation motion (DESIGN 7 "System-style transitions"; issue 220). The page records every view
 * transition the app starts and the class React put on the page wrapper at that moment, so the tests read what
 * happened instead of waiting on or measuring an animation.
 */
async function recordViewTransitions(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __vt: string[] };
    w.__vt = [];
    const original = document.startViewTransition?.bind(document);
    if (!original) return;
    document.startViewTransition = ((arg: Parameters<typeof original>[0]) => {
      const wrapper = document.querySelector<HTMLElement>("[data-nav-transition]");
      w.__vt.push(wrapper?.style.getPropertyValue("view-transition-class") || "(none)");
      return original(arg);
    }) as typeof document.startViewTransition;
  });
}

const started = (page: Page) => page.evaluate(() => (window as unknown as { __vt: string[] }).__vt);

test("a push slides in, the in-app Back pops, and browser Back stays instant (DESIGN 7)", async ({ page }) => {
  await recordViewTransitions(page);
  await page.goto("/welcome");
  await page.getByRole("link", { name: "Continue with email" }).click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expect.poll(() => started(page)).toEqual(["nav-push"]);

  await page.getByRole("link", { name: "Back" }).click();
  await expect(page.getByRole("link", { name: "Continue with email" })).toBeVisible();
  await expect.poll(() => started(page)).toEqual(["nav-push", "nav-pop"]);

  // History traversal is never animated, and still works.
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await page.goForward();
  await expect(page.getByRole("link", { name: "Continue with email" })).toBeVisible();
  expect(await started(page)).toEqual(["nav-push", "nav-pop"]);
});

test("under Reduce Motion no view transition starts at all (DESIGN 7)", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await recordViewTransitions(page);
  await page.goto("/welcome");
  await page.getByRole("link", { name: "Continue with email" }).click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await page.getByRole("link", { name: "Back" }).click();
  await expect(page.getByRole("link", { name: "Continue with email" })).toBeVisible();
  expect(await started(page)).toEqual([]);
});
