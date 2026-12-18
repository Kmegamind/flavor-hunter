import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import type { AppEventRow, EventStore } from "../events/log-event";
import { authEventFor, isFirstSignIn, recordSignIn } from "./events";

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

describe("recordSignIn (issue 150)", () => {
  type MemoryStore = EventStore & { rows: AppEventRow[] };
  function memoryStore(opts: { failInsert?: boolean; failRead?: boolean; rows?: AppEventRow[] } = {}): MemoryStore {
    const rows: AppEventRow[] = [...(opts.rows ?? [])];
    return {
      rows,
      async lastEvent(userId) {
        if (opts.failRead) throw new Error("db down");
        const mine = rows.filter((r) => r.user_id === userId);
        return mine.length ? mine[mine.length - 1] : null;
      },
      async insert(row) {
        if (opts.failInsert) throw new Error("db down");
        rows.push(row);
      },
    };
  }
  const newUser = { id: "u1", email_confirmed_at: T, last_sign_in_at: later(1) };
  const names = (store: MemoryStore) => store.rows.map((r) => r.event_name);

  it("writes sign_up_completed to app_events through logEvent, with the method and nothing personal", async () => {
    const store = memoryStore();
    await recordSignIn(store, { ...newUser, email: "x@example.com" } as never, "google");
    expect(store.rows).toHaveLength(1);
    expect(store.rows[0]).toMatchObject({
      user_id: "u1",
      event_name: "sign_up_completed",
      props: { method: "google" },
      client_ts: null,
    });
    expect(JSON.stringify(store.rows)).not.toContain("example.com");
  });

  it("records sign_in for a second sign-in seconds after sign-up (the user already has events)", async () => {
    const store = memoryStore();
    await recordSignIn(store, newUser, "email");
    await recordSignIn(store, { ...newUser, last_sign_in_at: later(3) }, "email");
    expect(names(store)).toEqual(["sign_up_completed", "sign_in"]);
  });

  it("records sign_in for an old account", async () => {
    const store = memoryStore();
    await recordSignIn(store, { ...newUser, last_sign_in_at: later(86_400) }, "email");
    expect(names(store)).toEqual(["sign_in"]);
  });

  it("falls back to the timestamps when earlier events cannot be read", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    let attempts = 0;
    const store = memoryStore();
    const flaky: MemoryStore = {
      ...store,
      async lastEvent(userId) {
        attempts += 1;
        if (attempts === 1) throw new Error("db down");
        return store.lastEvent(userId);
      },
    };
    await recordSignIn(flaky, newUser, "google");
    expect(names(store)).toEqual(["sign_up_completed"]);
    spy.mockRestore();
  });

  it("never fails sign-in when the event cannot be written", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(recordSignIn(memoryStore({ failInsert: true }), newUser, "email")).resolves.toBeUndefined();
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it("never fails sign-in when the store cannot be read at all", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(recordSignIn(memoryStore({ failRead: true }), newUser, "email")).resolves.toBeUndefined();
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});
