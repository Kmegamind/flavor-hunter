// @vitest-environment jsdom
/**
 * Issues #105 and #106 (feature 09 AC-09-11 to AC-09-15; DESIGN 5.9): the Start over and Delete account rows on
 * Settings open a confirmation dialog with the exact PRD copy (focus on Cancel, Escape cancels); confirming runs the
 * server action, clears this browser's storage and leaves for onboarding or the welcome screen.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SettingsScreen } from "../settings/settings-screen";
import { START_OVER_FAILED_TOAST, type StartOver, StartOverRow } from "../start-over/start-over-row";
import { DELETE_FAILED_TOAST, DeleteAccountRow } from "./delete-account-row";
import { accountMessage, DELETED_PARAM, PENDING_PARAM } from "./welcome-message";
import { ToastProvider } from "../../ui";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const toastText = () => document.querySelector("[data-toast]")?.textContent ?? null;
const dialog = () => screen.queryByRole("alertdialog");

describe("Start over (AC-09-11, AC-09-12)", () => {
  function renderRow(startOver: StartOver = vi.fn(async () => ({ ok: true as const }))) {
    const navigate = vi.fn();
    render(
      <ToastProvider placement="bottom">
        <StartOverRow startOver={startOver} navigate={navigate} />
      </ToastProvider>,
    );
    return { startOver, navigate };
  }

  it("asks first, with the PRD copy, a destructive Start over and Cancel; focus starts on Cancel", () => {
    const { startOver } = renderRow();
    fireEvent.click(screen.getByRole("button", { name: "Start over" }));
    const d = dialog()!;
    expect(d.getAttribute("aria-modal")).toBe("true");
    expect(d.textContent).toContain("Start over?");
    expect(d.textContent).toContain("This clears your taste, rules, lists and Passport. Your account stays.");
    const buttons = Array.from(d.querySelectorAll("button")).map((b) => b.textContent);
    expect(buttons).toEqual(["Cancel", "Start over"]);
    expect(document.activeElement?.textContent).toBe("Cancel");
    expect(startOver).not.toHaveBeenCalled();
  });

  it("Cancel and Escape close the dialog without starting over", () => {
    const { startOver } = renderRow();
    fireEvent.click(screen.getByRole("button", { name: "Start over" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(dialog()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Start over" }));
    fireEvent.keyDown(dialog()!, { key: "Escape" });
    expect(dialog()).toBeNull();
    expect(startOver).not.toHaveBeenCalled();
  });

  it("confirming resets on the server, clears this browser and lands on onboarding", async () => {
    const { startOver, navigate } = renderRow();
    localStorage.setItem("fh:my-taste", "old taste");
    fireEvent.click(screen.getByRole("button", { name: "Start over" }));
    const confirm = Array.from(dialog()!.querySelectorAll("button")).find((b) => b.textContent === "Start over")!;
    await act(async () => {
      fireEvent.click(confirm);
    });
    expect(startOver).toHaveBeenCalledOnce();
    expect(localStorage.length).toBe(0);
    expect(navigate).toHaveBeenCalledWith("/onboarding");
  });

  it("a failed reset keeps the user here and says so", async () => {
    const { navigate } = renderRow(vi.fn(async () => ({ ok: false as const, errorCode: "start_over_failed" })));
    fireEvent.click(screen.getByRole("button", { name: "Start over" }));
    const confirm = Array.from(dialog()!.querySelectorAll("button")).find((b) => b.textContent === "Start over")!;
    await act(async () => {
      fireEvent.click(confirm);
    });
    expect(navigate).not.toHaveBeenCalled();
    expect(dialog()).toBeNull();
    expect(toastText()).toBe(START_OVER_FAILED_TOAST);
  });
});

describe("Delete account (AC-09-13 to AC-09-15)", () => {
  type Result = { ok: true } | { ok: false; errorCode: "deletion_pending" | "delete_failed" };
  function renderRow(result: Result = { ok: true }) {
    const deleteAccount = vi.fn(async () => result);
    const navigate = vi.fn();
    render(
      <ToastProvider placement="bottom">
        <DeleteAccountRow deleteAccount={deleteAccount} navigate={navigate} />
      </ToastProvider>,
    );
    return { deleteAccount, navigate };
  }
  async function confirm() {
    const button = Array.from(dialog()!.querySelectorAll("button")).find((b) => b.textContent === "Delete account")!;
    await act(async () => {
      fireEvent.click(button);
    });
  }

  it("the first tap only opens the dialog with the PRD copy; the second tap deletes", async () => {
    const { deleteAccount, navigate } = renderRow();
    fireEvent.click(screen.getByRole("button", { name: "Delete account" }));
    expect(deleteAccount).not.toHaveBeenCalled();
    const d = dialog()!;
    expect(d.textContent).toContain("Delete account?");
    expect(d.textContent).toContain("This permanently deletes your account and everything in it. This can't be undone.");
    expect(document.activeElement?.textContent).toBe("Cancel");

    localStorage.setItem("fh:my-taste", "x");
    await confirm();
    expect(deleteAccount).toHaveBeenCalledOnce();
    expect(localStorage.length).toBe(0);
    expect(navigate).toHaveBeenCalledWith(`/welcome?account=${DELETED_PARAM}`);
  });

  it("a deletion that will be retried leaves for the welcome screen with the keep-trying message", async () => {
    const { navigate } = renderRow({ ok: false, errorCode: "deletion_pending" });
    fireEvent.click(screen.getByRole("button", { name: "Delete account" }));
    await confirm();
    expect(navigate).toHaveBeenCalledWith(`/welcome?account=${PENDING_PARAM}`);
  });

  it("a deletion that never started keeps the user here and says so", async () => {
    const { navigate } = renderRow({ ok: false, errorCode: "delete_failed" });
    fireEvent.click(screen.getByRole("button", { name: "Delete account" }));
    await confirm();
    expect(navigate).not.toHaveBeenCalled();
    expect(toastText()).toBe(DELETE_FAILED_TOAST);
  });
});

describe("welcome screen messages (AC-09-14, AC-09-15)", () => {
  it("maps the account parameter to the PRD copy", () => {
    expect(accountMessage(DELETED_PARAM)).toEqual({ text: "Your account was deleted.", error: false });
    expect(accountMessage(PENDING_PARAM)).toEqual({
      text: "We couldn't finish deleting your account. We'll keep trying.",
      error: true,
    });
    expect(accountMessage(undefined)).toBeNull();
    expect(accountMessage(["deleted", "x"])).toBeNull();
    expect(accountMessage("anything")).toBeNull();
  });
});

describe("Settings wiring", () => {
  it("the Start over and Delete account rows are buttons that open their dialogs", () => {
    render(
      <SettingsScreen
        initialName={null}
        save={vi.fn()}
        startOver={vi.fn(async () => ({ ok: true as const }))}
        deleteAccount={vi.fn(async () => ({ ok: true as const }))}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Start over" }));
    expect(dialog()?.textContent).toContain("Start over?");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete account" }));
    expect(dialog()?.textContent).toContain("Delete account?");
  });
});
