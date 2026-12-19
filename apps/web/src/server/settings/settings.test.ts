/**
 * Issue #92 (feature 05 AC-05-23, feature 09 AC-09-06): the server half of Settings. Saving the display name
 * (trimmed, empty clears it, too long refused), reading the account rows (email and sign-in method) and signing out
 * (the `sign_out` event with no props, logged before the session ends; a lost event never blocks sign-out).
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { accountOf, saveDisplayName, signOut, type SettingsDeps } from "./settings";

const USER = "11111111-1111-4111-8111-111111111111";

function fakeDeps(overrides: Partial<SettingsDeps> = {}) {
  const calls: string[] = [];
  const names: (string | null)[] = [];
  const events: { userId: string; eventName: string }[] = [];
  const deps: SettingsDeps = {
    async setDisplayName(_userId, name) {
      calls.push("setDisplayName");
      names.push(name);
    },
    async logEvent(userId, eventName) {
      calls.push(`event:${eventName}`);
      events.push({ userId, eventName });
    },
    async signOut() {
      calls.push("signOut");
    },
    ...overrides,
  };
  return { deps, calls, names, events };
}

describe("saveDisplayName (AC-05-23)", () => {
  it("saves the trimmed name and returns it", async () => {
    const { deps, names } = fakeDeps();
    await expect(saveDisplayName(deps, USER, "  Ana  ")).resolves.toEqual({ ok: true, displayName: "Ana" });
    expect(names).toEqual(["Ana"]);
  });

  it("clears the name when the field is emptied", async () => {
    const { deps, names } = fakeDeps();
    await expect(saveDisplayName(deps, USER, "   ")).resolves.toEqual({ ok: true, displayName: null });
    expect(names).toEqual([null]);
  });

  it("refuses a name longer than 80 characters or a value that is not text, and writes nothing", async () => {
    const { deps, names } = fakeDeps();
    await expect(saveDisplayName(deps, USER, "x".repeat(81))).resolves.toEqual({ ok: false, errorCode: "invalid_name" });
    await expect(saveDisplayName(deps, USER, 42)).resolves.toEqual({ ok: false, errorCode: "invalid_name" });
    expect(names).toEqual([]);
  });

  it("reports a failed write", async () => {
    const { deps } = fakeDeps({
      setDisplayName: async () => {
        throw new Error("db down");
      },
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(saveDisplayName(deps, USER, "Ana")).resolves.toEqual({ ok: false, errorCode: "save_failed" });
  });
});

describe("accountOf (AC-09-06)", () => {
  it("reads the email and a Google sign-in", () => {
    expect(accountOf({ email: "a@example.test", app_metadata: { provider: "google" } })).toEqual({
      email: "a@example.test",
      method: "google",
    });
  });

  it("reads an email-link sign-in", () => {
    expect(accountOf({ email: "a@example.test", app_metadata: { provider: "email" } }).method).toBe("email");
  });

  it("has no method when the provider is unknown or missing", () => {
    expect(accountOf({ email: "a@example.test", app_metadata: { provider: "github" } }).method).toBeNull();
    expect(accountOf({ email: undefined }).email).toBeNull();
  });
});

describe("signOut (AC-09-06, event sign_out)", () => {
  it("logs sign_out with no props while the session still exists, then ends the session", async () => {
    const { deps, calls, events } = fakeDeps();
    await expect(signOut(deps, USER)).resolves.toEqual({ ok: true });
    expect(calls).toEqual(["event:sign_out", "signOut"]);
    expect(events).toEqual([{ userId: USER, eventName: "sign_out" }]);
  });

  it("still signs out when the event cannot be written", async () => {
    const { deps, calls } = fakeDeps({
      logEvent: async () => {
        throw new Error("events down");
      },
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(signOut(deps, USER)).resolves.toEqual({ ok: true });
    expect(calls).toEqual(["signOut"]);
  });

  it("reports a failed sign-out", async () => {
    const { deps } = fakeDeps({
      signOut: async () => {
        throw new Error("auth down");
      },
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(signOut(deps, USER)).resolves.toEqual({ ok: false, errorCode: "sign_out_failed" });
  });
});
