import { expect, test } from "@playwright/test";

test("home page sends a signed-out visitor to the welcome screen on a phone", async ({ page }) => {
  await page.goto("/");

  expect(page.viewportSize()).toEqual({ width: 390, height: 844 });
  await expect(page).toHaveURL(/\/welcome$/);
  await expect(page.getByRole("heading", { level: 1, name: "Flavor Hunter" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Continue with Google/ })).toBeVisible();
});
