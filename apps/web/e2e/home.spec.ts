import { expect, test } from "@playwright/test";

test("home page shows the Flavor Hunter hello screen on a phone", async ({
  page,
}) => {
  await page.goto("/");

  expect(page.viewportSize()).toEqual({ width: 390, height: 844 });
  await expect(page).toHaveTitle("Flavor Hunter");
  await expect(
    page.getByRole("heading", { level: 1, name: "Flavor Hunter" }),
  ).toBeVisible();
  await expect(
    page.getByText("Taste the world. Keep a taste of home."),
  ).toBeVisible();
});
