// @vitest-environment jsdom
/**
 * Issue #57, AC-01-17: the "Skip" field turns typed ingredients into removable tokens (DESIGN 5.5 token field).
 * Tokens are normalised the way the server stores them (src/server/repos/onboarding.ts normalizeSkipTerm).
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

// The server check is imported for comparison; `server-only` throws outside a React Server environment.
vi.mock("server-only", () => ({}));

import { normalizeSkipTerm } from "../../server/repos/onboarding";

import { parseSkipTerm } from "./rules";
import { SkipTermsField } from "./skip-terms-field";

afterEach(cleanup);

function Harness({ initial = [], onChange }: { initial?: string[]; onChange?: (next: string[]) => void }) {
  const [terms, setTerms] = useState<readonly string[]>(initial);
  return (
    <SkipTermsField
      terms={terms}
      onChange={(next) => {
        setTerms(next);
        onChange?.([...next]);
      }}
    />
  );
}

const field = () => screen.getByRole("textbox", { name: "Skip ingredients" });

function type(text: string, key = "Enter") {
  fireEvent.change(field(), { target: { value: text } });
  fireEvent.keyDown(field(), { key });
}

describe("SkipTermsField (AC-01-17)", () => {
  it("Enter turns the typed ingredient into a removable token and clears the field", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    type("  Cilantro ");
    expect(onChange).toHaveBeenLastCalledWith(["cilantro"]);
    expect((field() as HTMLInputElement).value).toBe("");
    expect(screen.getByRole("button", { name: "Remove cilantro" })).toBeTruthy();
  });

  it("a comma also adds a token; a duplicate is kept once", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    type("cilantro", ",");
    type("blue cheese");
    type("CILANTRO");
    expect(onChange).toHaveBeenLastCalledWith(["cilantro", "blue cheese"]);
    expect(screen.getAllByRole("button", { name: /^Remove / })).toHaveLength(2);
  });

  it("leaving the field keeps what was typed (a skip is never lost on Continue)", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.change(field(), { target: { value: "olives" } });
    fireEvent.blur(field());
    expect(onChange).toHaveBeenLastCalledWith(["olives"]);
  });

  it("the remove button takes the token away", () => {
    const onChange = vi.fn();
    render(<Harness initial={["cilantro", "olives"]} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove cilantro" }));
    expect(onChange).toHaveBeenLastCalledWith(["olives"]);
    expect(screen.queryByRole("button", { name: "Remove cilantro" })).toBeNull();
  });

  it("text the server would refuse stays in the field with an inline error, and adds nothing", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    type("<b>");
    expect(onChange).not.toHaveBeenCalled();
    expect((field() as HTMLInputElement).value).toBe("<b>");
    const error = screen.getByText(/letters/);
    expect(field().getAttribute("aria-describedby")).toBe(error.id);
    type("");
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("parseSkipTerm matches the server's normalizeSkipTerm", () => {
  it.each(["Cilantro", "  blue   cheese ", "jalape\u00f1o", "\u9999\u83dc", "fish-sauce", "o'brien", "x".repeat(60)])(
    "accepts %j the same way",
    (raw) => {
      expect(parseSkipTerm(raw)).toBe(normalizeSkipTerm(raw));
    },
  );

  it.each(["", "   ", "<b>", "a,b", "x".repeat(61), "50%"])("refuses %j like the server", (raw) => {
    expect(parseSkipTerm(raw)).toBeNull();
    expect(() => normalizeSkipTerm(raw)).toThrow();
  });
});
