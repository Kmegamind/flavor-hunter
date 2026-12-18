import { describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import {
  EventPropsError,
  logEvent,
  SESSION_IDLE_MS,
  type AppEventRow,
  type EventStore,
  type LastEvent,
} from "./log-event";

const USER = "00000000-0000-4000-a000-00000000000a";
const NOW = new Date("2026-12-18T12:00:00.000Z");

/** In-memory EventStore: remembers what was inserted and answers lastEvent from a fixed value. */
function memoryStore(last: LastEvent | null = null) {
  const inserted: AppEventRow[] = [];
  const store: EventStore = {
    async lastEvent(userId) {
      expect(userId).toBe(USER);
      return last;
    },
    async insert(row) {
      inserted.push(row);
    },
  };
  return { store, inserted };
}

let idCounter = 0;
function fixedIds() {
  idCounter = 0;
  return () => `00000000-0000-4000-b000-${String(++idCounter).padStart(12, "0")}`;
}

const deps = (extra: Partial<Parameters<typeof logEvent>[2]> = {}) => ({
  now: () => NOW,
  newId: fixedIds(),
  appVersion: "0.1.0",
  ...extra,
});

describe("logEvent", () => {
  it("fills the whole envelope and inserts one row", async () => {
    const { store, inserted } = memoryStore();
    const row = await logEvent(
      store,
      {
        userId: USER,
        eventName: "eat_this",
        props: { dish_id: "d-123", slot: 2, is_home_pick: true },
        clientTs: "2026-12-18T11:59:58.500Z",
        engineVersion: "profile-heuristic-0.1.0+weights-none",
      },
      deps(),
    );

    expect(inserted).toEqual([row]);
    expect(row).toEqual({
      event_id: "00000000-0000-4000-b000-000000000001",
      user_id: USER,
      event_name: "eat_this",
      props: { dish_id: "d-123", slot: 2, is_home_pick: true },
      client_ts: "2026-12-18T11:59:58.500Z",
      server_ts: NOW.toISOString(),
      session_id: "00000000-0000-4000-b000-000000000002",
      app_version: "0.1.0",
      engine_version: "profile-heuristic-0.1.0+weights-none",
    });
  });

  it("uses empty props, null client_ts and null engine_version when they are not given", async () => {
    const { store } = memoryStore();
    const row = await logEvent(store, { userId: USER, eventName: "sign_out" }, deps());
    expect(row.props).toEqual({});
    expect(row.client_ts).toBeNull();
    expect(row.engine_version).toBeNull();
  });

  it("defaults app_version to the web app's package version", async () => {
    const { store } = memoryStore();
    const row = await logEvent(
      store,
      { userId: USER, eventName: "sign_out" },
      { now: () => NOW, newId: fixedIds() },
    );
    expect(row.app_version).toMatch(/^\d+\.\d+\.\d+/);
  });

  describe("session", () => {
    const SESSION = "00000000-0000-4000-c000-000000000001";
    const at = (msBeforeNow: number): LastEvent => ({
      session_id: SESSION,
      server_ts: new Date(NOW.getTime() - msBeforeNow).toISOString(),
    });

    it("starts a new session for a user's first event", async () => {
      const { store } = memoryStore(null);
      const row = await logEvent(store, { userId: USER, eventName: "today_opened" }, deps());
      expect(row.session_id).toBe("00000000-0000-4000-b000-000000000002");
    });

    it("keeps the session when the last event was under 30 minutes ago", async () => {
      const { store } = memoryStore(at(SESSION_IDLE_MS - 1000));
      const row = await logEvent(store, { userId: USER, eventName: "today_opened" }, deps());
      expect(row.session_id).toBe(SESSION);
    });

    it("starts a new session after exactly 30 minutes idle", async () => {
      const { store } = memoryStore(at(SESSION_IDLE_MS));
      const row = await logEvent(store, { userId: USER, eventName: "today_opened" }, deps());
      expect(row.session_id).not.toBe(SESSION);
      expect(row.session_id).toBe("00000000-0000-4000-b000-000000000002");
    });

    it("is 30 minutes", () => {
      expect(SESSION_IDLE_MS).toBe(30 * 60 * 1000);
    });
  });

  describe("props that could identify a person are refused before anything is written", () => {
    it.each([
      [{ email: "x" }],
      [{ name: "x" }],
      [{ Email: "x" }],
      [{ NAME: "x" }],
      [{ user_email: "x" }],
      [{ display_name: "x" }],
      [{ dish_name: "Mapo tofu" }],
      [{ user_id: USER }],
      [{ counts: { name: "nested" } }],
      [{ items: [{ email: "x" }] }],
    ])("rejects %j", async (props) => {
      const { store, inserted } = memoryStore();
      await expect(
        logEvent(store, { userId: USER, eventName: "test_event", props }, deps()),
      ).rejects.toBeInstanceOf(EventPropsError);
      expect(inserted).toEqual([]);
    });

    it("rejects a value that looks like an email address under any key", async () => {
      const { store, inserted } = memoryStore();
      await expect(
        logEvent(
          store,
          { userId: USER, eventName: "test_event", props: { source: "someone@example.com" } },
          deps(),
        ),
      ).rejects.toBeInstanceOf(EventPropsError);
      expect(inserted).toEqual([]);
    });

    it("rejects long strings, which would be free text rather than a code or an id", async () => {
      const { store } = memoryStore();
      await expect(
        logEvent(
          store,
          { userId: USER, eventName: "test_event", props: { reason: "x".repeat(65) } },
          deps(),
        ),
      ).rejects.toBeInstanceOf(EventPropsError);
    });

    it("accepts the PRD's own props, including has_name (a flag, not a name)", async () => {
      const { store, inserted } = memoryStore();
      await logEvent(
        store,
        {
          userId: USER,
          eventName: "onboarding_completed",
          props: { duration_ms: 81_000, n_homes: 1, has_name: true, heat: "medium", input: "free_text" },
        },
        deps(),
      );
      await logEvent(
        store,
        {
          userId: USER,
          eventName: "picks_shown",
          props: { dish_ids: ["d-1", "d-2", null], counts: { nope: 3, want: 2 } },
        },
        deps(),
      );
      expect(inserted).toHaveLength(2);
    });
  });

  describe("envelope checks", () => {
    it.each(["", "Eat This", "eat-this", "1st_event", "x".repeat(65)])(
      "rejects event name %j",
      async (eventName) => {
        const { store, inserted } = memoryStore();
        await expect(logEvent(store, { userId: USER, eventName }, deps())).rejects.toThrow();
        expect(inserted).toEqual([]);
      },
    );

    it("rejects a client timestamp that is not a date", async () => {
      const { store } = memoryStore();
      await expect(
        logEvent(store, { userId: USER, eventName: "sign_out", clientTs: "yesterday" }, deps()),
      ).rejects.toThrow();
    });

    it("rejects props that are not a plain object", async () => {
      const { store } = memoryStore();
      await expect(
        logEvent(
          store,
          { userId: USER, eventName: "sign_out", props: ["a"] as unknown as Record<string, unknown> },
          deps(),
        ),
      ).rejects.toBeInstanceOf(EventPropsError);
    });
  });
});
