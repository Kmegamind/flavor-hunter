// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { NAV_TRANSITION_UPDATE, NavTransition } from "./nav-transition";

afterEach(cleanup);

describe("NavTransition (DESIGN 7 push/pop)", () => {
  it("renders the page inside one opaque wrapper", () => {
    render(
      <NavTransition>
        <p>Page</p>
      </NavTransition>,
    );
    const wrapper = screen.getByText("Page").parentElement!;
    expect(wrapper.hasAttribute("data-nav-transition")).toBe(true);
    expect(wrapper.className).toContain("bg-bg");
  });

  it("slides only for a navigation tagged push or pop; every other update starts no view transition", () => {
    expect(NAV_TRANSITION_UPDATE).toEqual({ "nav-push": "nav-push", "nav-pop": "nav-pop", default: "none" });
  });
});
