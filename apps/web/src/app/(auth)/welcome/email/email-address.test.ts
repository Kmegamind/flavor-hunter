import { describe, expect, it } from "vitest";

import { normalizeEmail } from "./email-address";

describe("normalizeEmail (AC-09-02)", () => {
  it.each([
    ["friend@example.com", "friend@example.com"],
    ["  Friend.Name+food@Example.co.uk ", "Friend.Name+food@example.co.uk"],
    ["a@b.io", "a@b.io"],
  ])("accepts %j", (input, out) => expect(normalizeEmail(input)).toBe(out));

  it.each([
    "",
    "   ",
    "friend",
    "friend@",
    "@example.com",
    "friend@example",
    "friend@@example.com",
    "fr iend@example.com",
    "friend@exa mple.com",
    "friend@.example.com",
    "friend@example..com",
    `${"a".repeat(250)}@example.com`,
  ])("rejects %j", (input) => expect(normalizeEmail(input)).toBeNull());
});
