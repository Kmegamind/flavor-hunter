// @vitest-environment jsdom
/**
 * Issue #89, AC-05-13; rewritten for issue #253 (AC-05-29, DESIGN 6.8 row 2): the Food rules row under the taste
 * profile tags. One row whose title is the rules in short form, named "Food rules: {summary}", pushing My rules. The
 * "Food rules" header above it belongs to the Taste profile section (src/features/my-taste/taste-profile-section.tsx).
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { MY_RULES_HREF } from "../../lib/routes";
import { MyRulesSummaryRowView } from "./summary-row-view";

afterEach(cleanup);

describe("MyRulesSummaryRowView: the Food rules row (AC-05-13, AC-05-29)", () => {
  it('is one row named "Food rules: {summary}" with the short form as its title, linking to My rules', () => {
    render(<MyRulesSummaryRowView summary={"Vegetarian · No peanuts · Skip cilantro · Medium heat"} />);
    const link = screen.getByRole("link", { name: "Food rules: Vegetarian · No peanuts · Skip cilantro · Medium heat" });
    expect(link.getAttribute("href")).toBe(MY_RULES_HREF);
    expect(link.textContent).toContain("Vegetarian · No peanuts · Skip cilantro · Medium heat");
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    // The old "My rules" title is gone; the row is the Food rules part of the Taste profile.
    expect(screen.queryByText("My rules")).toBeNull();
  });

  it('shows "No rules set" when it is given that summary', () => {
    render(<MyRulesSummaryRowView summary="No rules set" />);
    expect(screen.getByRole("link", { name: "Food rules: No rules set" }).textContent).toContain("No rules set");
  });
});
