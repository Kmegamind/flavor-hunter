// @vitest-environment jsdom
/**
 * Issue #104 (AC-09-16; DESIGN 6.1): the Privacy page states what is stored (sign-in email, answers, rules, actions in
 * the app), why (picks and improving the model), that dish facts and taste answers (never email or name) go to the AI
 * provider to write reasons and recipes, that anonymised action data may be used for the model study, and how to
 * delete everything. Title-3 headings, body paragraphs and a footnote "Last updated".
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { PrivacyContent } from "./privacy-content";

afterEach(cleanup);

function section(name: string): string {
  const heading = screen.getByRole("heading", { level: 2, name });
  return heading.closest("section")?.textContent ?? "";
}

describe("Privacy content (AC-09-16)", () => {
  it("has the five sections, in order, as level-2 headings", () => {
    render(<PrivacyContent />);
    const headings = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(headings).toEqual([
      "What we store",
      "Why we store it",
      "What goes to the AI",
      "The model study",
      "Deleting everything",
    ]);
  });

  it("names what is stored: sign-in email, answers, rules and actions in the app", () => {
    render(<PrivacyContent />);
    const text = section("What we store");
    expect(text).toMatch(/sign-in email/);
    expect(text).toMatch(/answers/);
    expect(text).toMatch(/food rules/);
    expect(text).toMatch(/what you do in the app/);
  });

  it("says why: picks and improving the model", () => {
    render(<PrivacyContent />);
    const text = section("Why we store it");
    expect(text).toMatch(/pick dishes for you/);
    expect(text).toMatch(/make our picks better/);
  });

  it("says dish facts and taste answers, never email or name, go to the AI provider for reasons and recipes", () => {
    render(<PrivacyContent />);
    const text = section("What goes to the AI");
    expect(text).toMatch(/dish facts/);
    expect(text).toMatch(/taste answers/);
    expect(text).toMatch(/reasons and recipes/);
    expect(text).toMatch(/never your email or your name/);
  });

  it("says anonymised action data may be used for the model study", () => {
    render(<PrivacyContent />);
    const text = section("The model study");
    expect(text).toMatch(/may use what you do in the app/);
    expect(text).toMatch(/random study id/);
  });

  it("says how to delete everything", () => {
    render(<PrivacyContent />);
    const text = section("Deleting everything");
    expect(text).toMatch(/Settings.*Delete account/);
    expect(text).toMatch(/everything stored about you/);
  });

  it("ends with a Last updated footnote", () => {
    render(<PrivacyContent />);
    expect(screen.getByText(/^Last updated /)).toBeTruthy();
  });
});
