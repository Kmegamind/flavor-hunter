// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { PlaceMark } from "./place-mark";

afterEach(cleanup);

// Regional indicator pairs, written as escapes so the rule is visible in the test.
const FLAG_TW = "\u{1F1F9}\u{1F1FC}";
const FLAG_JP = "\u{1F1EF}\u{1F1F5}";
const FLAG_HK = "\u{1F1ED}\u{1F1F0}";

describe("place mark (DESIGN 5, owner decision 2026-12-17)", () => {
  it("shows the flag emoji for an ordinary place, hidden from screen readers", () => {
    const { container } = render(<PlaceMark iso2="JP" flag={FLAG_JP} />);
    const mark = container.firstElementChild!;
    expect(mark.textContent).toBe(FLAG_JP);
    expect(mark.getAttribute("aria-hidden")).toBe("true");
  });

  it("keeps the regional flag for Hong Kong, China", () => {
    const { container } = render(<PlaceMark iso2="HK" flag={FLAG_HK} />);
    expect(container.textContent).toBe(FLAG_HK);
  });

  it("shows the neutral location icon for Chinese Taipei, never its flag emoji, even when the row carries one", () => {
    const { container } = render(<PlaceMark iso2="TW" flag={FLAG_TW} />);
    expect(container.textContent).not.toContain(FLAG_TW);
    const svg = container.querySelector("svg");
    expect(svg).not.toBeNull();
    expect(container.firstElementChild!.getAttribute("aria-hidden")).toBe("true");
  });

  it("shows the location icon when a place has no flag", () => {
    const { container } = render(<PlaceMark iso2="XK" flag={null} />);
    expect(container.querySelector("svg")).not.toBeNull();
  });
});
