// @vitest-environment jsdom
/** Issue #89, AC-05-13: the My rules summary row on My Taste pushes the My rules screen. */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { MY_RULES_HREF } from "../../lib/routes";
import { MyRulesSummaryRowView } from "./summary-row-view";

afterEach(cleanup);

describe("MyRulesSummaryRowView (AC-05-13)", () => {
  it('is one row titled "My rules" with the short form, linking to the My rules screen', () => {
    render(<MyRulesSummaryRowView summary={"Medium heat · No peanuts · Skip cilantro"} />);
    const link = screen.getByRole("link", { name: /My rules/ });
    expect(link.getAttribute("href")).toBe(MY_RULES_HREF);
    expect(link.textContent).toContain("Medium heat · No peanuts · Skip cilantro");
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
  });

  it('shows "No rules set" when it is given that summary', () => {
    render(<MyRulesSummaryRowView summary="No rules set" />);
    expect(screen.getByRole("link", { name: /My rules/ }).textContent).toContain("No rules set");
  });
});
