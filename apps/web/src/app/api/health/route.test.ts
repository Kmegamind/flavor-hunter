import { afterEach, describe, expect, it, vi } from "vitest";

// Outside a Next.js request there is nothing to wait for.
vi.mock("next/server", () => ({ connection: async () => {} }));

import { GET } from "./route";

// Fake values only.
const FAKE_URL = "https://example-project.supabase.co";
const FAKE_SECRET = "sb_secret_FAKEfakeFAKEfake00000000";
const FAKE_PUBLISHABLE = "sb_publishable_FAKEfakeFAKEfake0000";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("GET /api/health", () => {
  it("reports ok and the public Supabase URL, never a key", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", FAKE_URL);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", FAKE_PUBLISHABLE);
    vi.stubEnv("SUPABASE_SECRET_KEY", FAKE_SECRET);

    const res = await GET();
    const text = await res.text();

    expect(res.status).toBe(200);
    expect(JSON.parse(text)).toEqual({ status: "ok", supabaseUrl: FAKE_URL });
    expect(text).not.toContain(FAKE_SECRET);
    expect(text).not.toContain(FAKE_PUBLISHABLE);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
  });

  it("still answers, with a null URL, when Supabase is not configured", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");

    const res = await GET();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok", supabaseUrl: null });
  });
});
