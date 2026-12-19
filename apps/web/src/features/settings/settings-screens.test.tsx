// @vitest-environment jsdom
/**
 * Issue #92: the Settings and Account screens (feature 05 AC-05-23, feature 09 AC-09-06; DESIGN 6.9). Settings shows
 * Name (saves on blur, toast "Saved."), Account, Privacy, Start over and Delete account; Account shows the email, the
 * sign-in method and Sign out, which ends the session, clears the browser's storage and leaves for the welcome screen.
 * My Taste's trailing bar button opens Settings.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MY_TASTE_CACHE_KEY } from "../my-taste/cache";
import { AccountScreen } from "./account-screen";
import { SETTINGS_HREF, SettingsBarButton } from "./settings-bar-button";
import { SettingsScreen } from "./settings-screen";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const toastText = () => document.querySelector("[data-toast]")?.textContent ?? null;
const nameField = () => screen.getByRole("textbox", { name: "Name" });

describe("Settings screen (AC-05-23)", () => {
  it("has a Back link to My Taste, an inline title and the five rows", () => {
    render(<SettingsScreen initialName="Ana" save={vi.fn()} />);
    expect(screen.getByRole("heading", { level: 1, name: "Settings" })).toBeTruthy();
    expect(screen.getByRole("link", { name: /My Taste/ }).getAttribute("href")).toBe("/my-taste");
    expect((nameField() as HTMLInputElement).value).toBe("Ana");
    expect(screen.getByRole("link", { name: /Account/ }).getAttribute("href")).toBe("/settings/account");
    expect(screen.getByRole("link", { name: /Privacy/ }).getAttribute("href")).toBe("/privacy?from=settings");
    expect(screen.getByText("Start over")).toBeTruthy();
    expect(screen.getByText("Delete account")).toBeTruthy();
  });

  it("saves a changed name on blur and says Saved.", async () => {
    const save = vi.fn(async (name: unknown) => ({ ok: true as const, displayName: String(name).trim() || null }));
    render(<SettingsScreen initialName={null} save={save} />);
    fireEvent.change(nameField(), { target: { value: " Ben " } });
    await act(async () => {
      fireEvent.blur(nameField());
    });
    expect(save).toHaveBeenCalledWith(" Ben ");
    expect(toastText()).toBe("Saved.");
    expect((nameField() as HTMLInputElement).value).toBe("Ben");
  });

  it("does not save when the name did not change", async () => {
    const save = vi.fn();
    render(<SettingsScreen initialName="Ana" save={save} />);
    await act(async () => {
      fireEvent.blur(nameField());
    });
    expect(save).not.toHaveBeenCalled();
  });

  it("says so when the save fails and keeps the typed name", async () => {
    const save = vi.fn(async () => ({ ok: false as const, errorCode: "save_failed" as const }));
    render(<SettingsScreen initialName="Ana" save={save} />);
    fireEvent.change(nameField(), { target: { value: "Ben" } });
    await act(async () => {
      fireEvent.blur(nameField());
    });
    expect(toastText()).toBe("Couldn't save your name. Try again.");
    expect((nameField() as HTMLInputElement).value).toBe("Ben");
  });
});

describe("Account screen (AC-09-06)", () => {
  it("shows the email, the sign-in method and Sign out, with a Back link to Settings", () => {
    render(<AccountScreen account={{ email: "a@example.test", method: "google" }} signOut={vi.fn()} />);
    expect(screen.getByRole("heading", { level: 1, name: "Account" })).toBeTruthy();
    expect(screen.getByRole("link", { name: /Settings/ }).getAttribute("href")).toBe(SETTINGS_HREF);
    expect(screen.getByText("a@example.test")).toBeTruthy();
    expect(screen.getByText("Google")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
  });

  it("names an email-link sign-in", () => {
    render(<AccountScreen account={{ email: "a@example.test", method: "email" }} signOut={vi.fn()} />);
    expect(screen.getByText("Email link")).toBeTruthy();
  });

  it("signs out, clears browser storage and leaves for the welcome screen", async () => {
    localStorage.setItem(MY_TASTE_CACHE_KEY, "x");
    const navigate = vi.fn();
    const signOut = vi.fn(async () => ({ ok: true as const }));
    render(<AccountScreen account={{ email: "a@example.test", method: "email" }} signOut={signOut} navigate={navigate} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    });
    expect(signOut).toHaveBeenCalledOnce();
    expect(localStorage.getItem(MY_TASTE_CACHE_KEY)).toBeNull();
    expect(navigate).toHaveBeenCalledWith("/welcome");
  });

  it("keeps the user here with a toast when sign-out fails", async () => {
    localStorage.setItem(MY_TASTE_CACHE_KEY, "x");
    const navigate = vi.fn();
    const signOut = vi.fn(async () => ({ ok: false as const, errorCode: "sign_out_failed" as const }));
    render(<AccountScreen account={{ email: "a@example.test", method: "email" }} signOut={signOut} navigate={navigate} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    });
    expect(navigate).not.toHaveBeenCalled();
    expect(toastText()).toBe("Couldn't sign out. Try again.");
  });
});

describe("Settings bar button on My Taste (AC-05-23)", () => {
  it("links to Settings", () => {
    render(<SettingsBarButton />);
    expect(screen.getByRole("link", { name: "Settings" }).getAttribute("href")).toBe("/settings");
  });
});
