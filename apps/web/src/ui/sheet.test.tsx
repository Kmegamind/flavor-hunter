// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { Sheet, type SheetDetent } from "./sheet";

function Harness({ detent = "medium" as SheetDetent, done = true }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open
      </button>
      <button type="button">Behind</button>
      <Sheet open={open} onClose={() => setOpen(false)} title="Why not?" detent={detent} done={done}>
        <button type="button">First reason</button>
        <a href="#x">Last link</a>
      </Sheet>
    </>
  );
}

function open(props?: Parameters<typeof Harness>[0]) {
  render(<Harness {...props} />);
  const trigger = screen.getByRole("button", { name: "Open" });
  trigger.focus();
  fireEvent.click(trigger);
  return trigger;
}

const tab = (shift = false) => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Tab", shiftKey: shift });

afterEach(cleanup);

describe("sheet (DESIGN 5.9)", () => {
  it("is a modal dialog named by its title", () => {
    open();
    const dialog = screen.getByRole("dialog", { name: "Why not?" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(screen.getByRole("heading", { name: "Why not?" })).toBeTruthy();
  });

  it("moves focus into the sheet when it opens", () => {
    open();
    expect(screen.getByRole("dialog").contains(document.activeElement)).toBe(true);
  });

  it("traps Tab and Shift+Tab inside the sheet", () => {
    open();
    const dialog = screen.getByRole("dialog");
    const focusables = Array.from(dialog.querySelectorAll<HTMLElement>("button, a[href]"));
    const first = focusables[0];
    const last = focusables[focusables.length - 1];

    last.focus();
    tab();
    expect(document.activeElement).toBe(first);

    first.focus();
    tab(true);
    expect(document.activeElement).toBe(last);

    for (let i = 0; i < focusables.length * 2; i++) {
      tab();
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
  });

  it("Escape closes it and returns focus to the trigger", () => {
    const trigger = open();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("a tap on the scrim closes it", () => {
    const trigger = open();
    fireEvent.click(screen.getByTestId("sheet-scrim"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("the Done button closes it", () => {
    open();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows no Done button when not asked for", () => {
    open({ done: false });
    expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
  });

  it("opens at the requested detent and the grabber button switches between medium and large", () => {
    open({ detent: "medium" });
    const dialog = screen.getByRole("dialog");
    expect(dialog.getAttribute("data-detent")).toBe("medium");
    const grabber = screen.getByRole("button", { name: "Expand sheet" });
    fireEvent.click(grabber);
    expect(dialog.getAttribute("data-detent")).toBe("large");
    fireEvent.click(screen.getByRole("button", { name: "Collapse sheet" }));
    expect(dialog.getAttribute("data-detent")).toBe("medium");
  });

  it("can keep the header title for screen readers only, when the content draws its own (Picks Refreshed)", () => {
    render(
      <Sheet open onClose={() => {}} title="Picks refreshed" titleHidden>
        <p>Body</p>
      </Sheet>,
    );
    expect(screen.getByRole("dialog", { name: "Picks refreshed" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Picks refreshed" }).className).toContain("sr-only");
  });

  it("renders nothing while closed", () => {
    render(<Harness />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
