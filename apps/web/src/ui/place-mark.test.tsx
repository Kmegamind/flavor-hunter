// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { PlaceMark } from "./place-mark";

afterEach(cleanup);

const FLAG_JP = "\u{1F1EF}\u{1F1F5}";

describe("place mark (DESIGN 5): it only reads the data", () => {
  it("shows the flag the places table gives, hidden from screen readers", () => {
    const { container } = render(<PlaceMark flag={FLAG_JP} />);
    const mark = container.firstElementChild!;
    expect(mark.textContent).toBe(FLAG_JP);
    expect(container.querySelector("svg")).toBeNull();
    expect(mark.getAttribute("aria-hidden")).toBe("true");
  });

  it("shows the neutral location icon when the places table gives no flag", () => {
    const { container } = render(<PlaceMark flag={null} />);
    expect(container.querySelector("svg")).not.toBeNull();
    expect(container.firstElementChild!.getAttribute("aria-hidden")).toBe("true");
  });
});
