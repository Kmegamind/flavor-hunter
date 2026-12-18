import { expect, test } from "@playwright/test";

test("hidden /api/health answers with JSON and no secrets", async ({ request }) => {
  const res = await request.get("/api/health");

  expect(res.status()).toBe(200);
  expect(res.headers()["cache-control"]).toBe("no-store");

  const body = await res.json();
  expect(Object.keys(body).sort()).toEqual(["status", "supabaseUrl"]);
  expect(body.status).toBe("ok");
  // CI builds without Supabase variables (null); a deployment shows its project URL.
  if (body.supabaseUrl !== null) {
    expect(body.supabaseUrl).toMatch(/^https?:\/\//);
  }

  const text = JSON.stringify(body);
  expect(text).not.toMatch(/sb_secret_|sb_publishable_|sk-ant-/);
});
