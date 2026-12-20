import { describe, expect, it } from "vitest";

import { freshTodayStartHref, TODAY_START_HREF, todayStartToken } from "./start";

describe("Today start token (AC-01-23, AC-03-18)", () => {
  it("reads a non-empty start value as the token, anything else as no start", () => {
    expect(todayStartToken("1")).toBe("1");
    expect(todayStartToken("k2")).toBe("k2");
    expect(todayStartToken("")).toBeNull();
    expect(todayStartToken(undefined)).toBeNull();
    expect(todayStartToken(["1", "2"])).toBeNull();
  });

  it("gives the onboarding reveal a fixed start address", () => {
    expect(TODAY_START_HREF).toBe("/today?start=1");
  });

  it("gives every See new picks a new address, so a kept Today screen still starts (issue 206)", () => {
    const a = freshTodayStartHref();
    const b = freshTodayStartHref();
    expect(a).toMatch(/^\/today\?start=[a-z0-9]+$/);
    expect(a).not.toBe(b);
    expect(todayStartToken(new URL(a, "http://localhost").searchParams.get("start") ?? undefined)).not.toBeNull();
  });
});
