import { describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { buildPrompt, PromptPrivacyError, type PromptContext } from "./prompt";

const USER_ID = "00000000-0000-4000-a000-00000000000a";
const EMAIL = "someone@flavor-hunter.test";
const DISPLAY_NAME = "Mei Lin";
const identity = { userId: USER_ID, email: EMAIL, displayName: DISPLAY_NAME };

const schema = {
  type: "object",
  properties: { reason: { type: "string" } },
  required: ["reason"],
  additionalProperties: false,
} as const;

const goodContext: PromptContext = {
  dishes: [{ id: "dish-mapo-tofu", name: "Mapo tofu", place: "Sichuan, China", topFlavours: ["numbing", "spicy"] }],
  homePlaces: ["Chinese Taipei"],
  favourites: ["Beef noodle soup"],
  ruleNames: ["No pork"],
  hungerLevel: "Hungry",
};

function build(context: unknown) {
  return buildPrompt(
    { instructions: "Write one reason for the dish.", context: context as PromptContext, schema },
    identity,
  );
}

describe("buildPrompt (AC-08-04)", () => {
  it("builds a system and a user message from the allowed fields", () => {
    const messages = build(goodContext);
    expect(messages.map((m) => m.role)).toEqual(["system", "user"]);
    expect(JSON.parse(messages[1].content)).toEqual(goodContext);
  });

  it("asks for JSON and includes the output schema (DeepSeek JSON mode needs the word json)", () => {
    const [system] = build(goodContext);
    expect(system.content).toContain("Write one reason for the dish.");
    expect(system.content.toLowerCase()).toContain("json");
    expect(system.content).toContain(JSON.stringify(schema));
  });

  it.each([
    ["email", { ...goodContext, email: EMAIL }],
    ["displayName", { ...goodContext, displayName: DISPLAY_NAME }],
    ["display_name", { ...goodContext, display_name: DISPLAY_NAME }],
    ["userId", { ...goodContext, userId: USER_ID }],
    ["user_id", { ...goodContext, user_id: USER_ID }],
    ["any other top-level field", { ...goodContext, notes: "free text" }],
  ])("rejects a context with %s", (_label, context) => {
    expect(() => build(context)).toThrow(PromptPrivacyError);
  });

  it.each([
    ["an email key inside a dish", { dishes: [{ name: "Laksa", email: "x@y.test" }] }],
    ["a user_id key inside a dish", { dishes: [{ name: "Laksa", user_id: "abc" }] }],
    ["a displayName key inside a dish", { dishes: [{ name: "Laksa", displayName: "Mei" }] }],
  ])("rejects %s", (_label, context) => {
    expect(() => build(context)).toThrow(PromptPrivacyError);
  });

  it.each([
    ["the user's id", { favourites: [`dish for ${USER_ID}`] }],
    ["the user's email, in any case", { favourites: [EMAIL.toUpperCase()] }],
    ["the user's display name", { dishes: [{ name: `${DISPLAY_NAME}'s dumplings` }] }],
    ["any email address", { favourites: ["write to other.person@example.com"] }],
  ])("rejects a value containing %s", (_label, context) => {
    expect(() => build(context)).toThrow(PromptPrivacyError);
  });

  it("names the offending field but never echoes its value", () => {
    let caught: unknown;
    try {
      build({ favourites: [EMAIL] });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(PromptPrivacyError);
    const message = (caught as Error).message;
    expect(message).toContain("favourites[0]");
    expect(message).not.toContain(EMAIL);
  });

  it("does not treat a short display name as a match inside ordinary words", () => {
    // A two-letter display name must not block every dish containing those letters.
    const messages = buildPrompt(
      { instructions: "x", context: { favourites: ["Bánh mì", "Pad thai"] }, schema },
      { userId: USER_ID, email: EMAIL, displayName: "Pa" },
    );
    expect(messages).toHaveLength(2);
  });
});
