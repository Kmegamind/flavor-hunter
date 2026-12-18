import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import type { AppEventRow, EventStore } from "../events/log-event";
import { authEventFor, isFirstSignIn, recordAuthEvent } from "./events";

const T = "2026-12-18T10:00:00.000Z";
const later = (seconds: number) => new Date(Date.parse(T) + seconds * 1000).toISOString();

describe("isFirstSignIn", () => {
  it("is true when the email was confirmed by this sign-in (new email or Google account)", () => {
    expect(isFirstSignIn({ email_confirmed_at: T, last_sign_in_at: later(1) })).toBe(true);
  });

  it("is false when the email was confirmed long before this sign-in", () => {
    expect(isFirstSignIn({ email_confirmed_at: T, last_sign_in_at: later(3600) })).toBe(false);
  });

  it("is false when a timestamp is missing", () => {
    expect(isFirstSignIn({ email_confirmed_at: undefined, last_sign_in_at: later(1) })).toBe(false);
    expect(isFirstSignIn({ email_confirmed_at: T, last_sign_in_at: undefined })).toBe(false);
  });
});

describe("authEventFor (feature 09 analytics)", () => {
  const user = { id: "u1", email_confirmed_at: T, last_sign_in_at: later(1) };

  it("records sign_up_completed with the method on the first sign-in", () => {
    expect(authEventFor(user, "google")).toEqual({
      name: "sign_up_completed",
      userId: "u1",
      props: { method: "google" },
    });
  });

  it("records sign_in with the method afterwards", () => {
    expect(authEventFor({ ...user, last_sign_in_at: later(86_400) }, "email")).toEqual({
      name: "sign_in",
      userId: "u1",
      props: { method: "email" },
    });
  });

  it("carries no email or name", () => {
    const e = authEventFor({ ...user, email: "x@example.com" } as never, "email");
    expect(JSON.stringify(e)).not.toContain("example.com");
  });
});

describe("recordAuthEvent", () => {
  function memoryStore(fail = false): EventStore & { rows: AppEventRow[] } {
    const rows: AppEventRow[] = [];
    return {
      rows,
      async lastEvent() {
        return null;
      },
      async insert(row) {
        if (fail) throw new Error("db down");
        rows.push(row);
      },
    };
  }

  it("writes the event to app_events through logEvent, with the method and no email", async () => {
    const store = memoryStore();
    await recordAuthEvent(store, { name: "sign_up_completed", userId: "u1", props: { method: "google" } });
    expect(store.rows).toHaveLength(1);
    expect(store.rows[0]).toMatchObject({
      user_id: "u1",
      event_name: "sign_up_completed",
      props: { method: "google" },
      client_ts: null,
    });
  });

  it("never fails sign-in when the event cannot be written", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      recordAuthEvent(memoryStore(true), { name: "sign_in", userId: "u1", props: { method: "email" } }),
    ).resolves.toBeUndefined();
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});
