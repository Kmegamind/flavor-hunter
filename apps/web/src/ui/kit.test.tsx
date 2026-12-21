// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Button } from "./button";
import { ListRow, ListSection } from "./list";
import { ContentUnavailable, ErrorState, PlaceholderCard } from "./states";

afterEach(cleanup);

describe("buttons (DESIGN 5.2)", () => {
  it("is a real button, type=button by default", () => {
    render(<Button>Eat this</Button>);
    expect(screen.getByRole("button", { name: "Eat this" }).getAttribute("type")).toBe("button");
  });

  it("disabled stays focusable, is aria-disabled and ignores clicks", () => {
    const onClick = vi.fn();
    render(
      <Button disabled onClick={onClick}>
        Eat this
      </Button>,
    );
    const button = screen.getByRole("button", { name: "Eat this" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.hasAttribute("disabled")).toBe(false);
    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it("each variant has its own look", () => {
    const variants = ["prominent", "bordered", "bordered-small", "plain", "destructive", "circle"] as const;
    render(
      <>
        {variants.map((v) => (
          <Button key={v} variant={v} aria-label={v}>
            {v === "circle" ? null : v}
          </Button>
        ))}
      </>,
    );
    const classes = variants.map((v) => screen.getByRole("button", { name: v }).className);
    expect(new Set(classes).size).toBe(variants.length);
    expect(screen.getByRole("button", { name: "destructive" }).className).toContain("text-destructive");
  });

  it("done: Matcha fill, a checkmark and the label, aria-disabled, never the grey disabled look (DESIGN 5.2, C15)", () => {
    const onClick = vi.fn();
    render(
      <>
        <Button done onClick={onClick}>
          Eating this
        </Button>
        <Button variant="bordered-small" done aria-label="small">
          Eating this
        </Button>
        <Button variant="plain" done aria-label="plain">
          Eating this
        </Button>
      </>,
    );
    const button = screen.getByRole("button", { name: "Eating this" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.getAttribute("data-state")).toBe("done");
    expect(button.className).toContain("bg-matcha");
    expect(button.className).toContain("text-on-matcha");
    expect(button.className).not.toContain("bg-fill");
    expect(button.className).not.toContain("bg-tint");
    // The check is decoration: the spoken name stays the label.
    expect(button.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
    for (const name of ["small", "plain"]) {
      const b = screen.getByRole("button", { name });
      expect(b.className).toContain("bg-matcha");
      expect(b.className).toContain("h-control");
      expect(b.querySelector("svg")).not.toBeNull();
    }
  });

  it("not done: no done state and no check", () => {
    render(<Button>Eat this</Button>);
    const button = screen.getByRole("button", { name: "Eat this" });
    expect(button.hasAttribute("data-state")).toBe(false);
    expect(button.querySelector("svg")).toBeNull();
  });
});

describe("grouped list (DESIGN 5.4)", () => {
  it("renders a section header, rows and a footer", () => {
    render(
      <ListSection header="Dietary rules" footer="We never show a dish that breaks a rule.">
        <ListRow title="Vegetarian" />
        <ListRow title="Halal" subtitle="No pork, no alcohol" />
      </ListSection>,
    );
    expect(screen.getByText("Dietary rules")).toBeTruthy();
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByText("No pork, no alcohol")).toBeTruthy();
    expect(screen.getByText("We never show a dish that breaks a rule.")).toBeTruthy();
  });

  it("a multi-select row is a checkbox the whole row toggles", () => {
    const onCheckedChange = vi.fn();
    render(
      <ListSection header="Rules">
        <ListRow title="Vegan" selection={{ kind: "checkbox", checked: false, onCheckedChange }} />
      </ListSection>,
    );
    const row = screen.getByRole("checkbox", { name: "Vegan" });
    expect(row.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(row);
    expect(onCheckedChange).toHaveBeenCalledWith(true);
  });

  it("single-select rows are radios inside a named radio group", () => {
    render(
      <ListSection header="Heat" selectionGroup="radio">
        <ListRow title="Mild" selection={{ kind: "radio", checked: true, onCheckedChange: () => {} }} />
        <ListRow title="Hot" selection={{ kind: "radio", checked: false, onCheckedChange: () => {} }} />
      </ListSection>,
    );
    expect(screen.getByRole("radiogroup", { name: "Heat" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Mild" }).getAttribute("aria-checked")).toBe("true");
  });

  it("a push row is a link; an action row is a button", () => {
    const onClick = vi.fn();
    render(
      <ListSection>
        <ListRow title="Privacy" href="/privacy" trailing="chevron" />
        <ListRow title="Start over" onClick={onClick} />
      </ListSection>,
    );
    expect(screen.getByRole("link", { name: "Privacy" }).getAttribute("href")).toBe("/privacy");
    fireEvent.click(screen.getByRole("button", { name: "Start over" }));
    expect(onClick).toHaveBeenCalled();
  });
});

describe("placeholder, empty and error states (DESIGN 5.12)", () => {
  it("a placeholder card is busy and says Loading once", () => {
    render(<PlaceholderCard />);
    const card = screen.getByText("Loading").closest("[aria-busy]");
    expect(card?.getAttribute("aria-busy")).toBe("true");
    expect(screen.getAllByText("Loading")).toHaveLength(1);
  });

  it("content unavailable shows title, message and optional action", () => {
    const onAction = vi.fn();
    render(<ContentUnavailable title="No picks right now" message="Try a different hunger level." action={{ label: "Change", onClick: onAction }} />);
    expect(screen.getByRole("heading", { name: "No picks right now" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Change" }));
    expect(onAction).toHaveBeenCalled();
  });

  it("the error state offers Try again", () => {
    const onRetry = vi.fn();
    render(<ErrorState onRetry={onRetry} />);
    expect(screen.getByRole("heading")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
