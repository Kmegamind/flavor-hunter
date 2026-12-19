import { describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import type { AppEventRow, EventStore } from "../events/log-event";
import { parseTodayModeRequest, readStoredTodayMode, todayModeResponse, type TodayModeDeps, type TodayModeStore } from "./mode";

const USER = "00000000-0000-4000-a000-00000000000a";

function fakes(stored: string | null = null, opts: { failWrite?: boolean; failEvents?: boolean } = {}) {
  const writes: { userId: string; mode: string }[] = [];
  const events: AppEventRow[] = [];
  const store: TodayModeStore = {
    async read(userId) {
      expect(userId).toBe(USER);
      return stored as never;
    },
    async write(userId, mode) {
      if (opts.failWrite) throw new Error("db down");
      writes.push({ userId, mode });
    },
  };
  const eventStore: EventStore = {
    async lastEvent() {
      return null;
    },
    async insert(row) {
      if (opts.failEvents) throw new Error("events down");
      events.push(row);
    },
  };
  return { store, eventStore, writes, events };
}

const put = (body: unknown) =>
  new Request("http://localhost/api/today/mode", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

function deps(f: ReturnType<typeof fakes>, userId: string | null = USER): TodayModeDeps {
  return { sessionUserId: async () => userId, store: f.store, events: f.eventStore, warn: () => {} };
}

describe("parseTodayModeRequest", () => {
  it("accepts the two modes", () => {
    expect(parseTodayModeRequest({ mode: "cook" })).toBe("cook");
    expect(parseTodayModeRequest({ mode: "eat_out" })).toBe("eat_out");
  });

  it("refuses anything else", () => {
    for (const body of [null, [], {}, { mode: "eat" }, { mode: 1 }, "cook"]) {
      expect(parseTodayModeRequest(body)).toBeNull();
    }
  });
});

describe("PUT /api/today/mode (AC-02-09)", () => {
  it("remembers the tapped mode and logs mode_switched with `to`", async () => {
    const f = fakes();
    const res = await todayModeResponse(put({ mode: "eat_out" }), deps(f));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ mode: "eat_out" });
    expect(f.writes).toEqual([{ userId: USER, mode: "eat_out" }]);
    expect(f.events).toHaveLength(1);
    expect(f.events[0]).toMatchObject({ user_id: USER, event_name: "mode_switched", props: { to: "eat_out" } });
  });

  it("answers 401 to a signed-out caller and writes nothing", async () => {
    const f = fakes();
    const res = await todayModeResponse(put({ mode: "cook" }), deps(f, null));
    expect(res.status).toBe(401);
    expect(f.writes).toEqual([]);
    expect(f.events).toEqual([]);
  });

  it("answers 400 to a bad body and writes nothing", async () => {
    const f = fakes();
    expect((await todayModeResponse(put({ mode: "takeaway" }), deps(f))).status).toBe(400);
    expect((await todayModeResponse(put("not json"), deps(f))).status).toBe(400);
    expect(f.writes).toEqual([]);
    expect(f.events).toEqual([]);
  });

  it("answers 503 without internals when the choice cannot be stored, and logs nothing", async () => {
    const f = fakes(null, { failWrite: true });
    const res = await todayModeResponse(put({ mode: "cook" }), deps(f));
    expect(res.status).toBe(503);
    expect(JSON.stringify(await res.json())).not.toContain("db down");
    expect(f.events).toEqual([]);
  });

  it("still remembers the choice when the event cannot be logged", async () => {
    const f = fakes(null, { failEvents: true });
    const res = await todayModeResponse(put({ mode: "cook" }), deps(f));
    expect(res.status).toBe(200);
    expect(f.writes).toEqual([{ userId: USER, mode: "cook" }]);
  });
});

describe("readStoredTodayMode", () => {
  it("returns the remembered mode", async () => {
    expect(await readStoredTodayMode(fakes("eat_out").store, USER)).toBe("eat_out");
    expect(await readStoredTodayMode(fakes("cook").store, USER)).toBe("cook");
  });

  it("returns null when the user never chose, or the value is not a mode", async () => {
    expect(await readStoredTodayMode(fakes(null).store, USER)).toBeNull();
    expect(await readStoredTodayMode(fakes("brunch").store, USER)).toBeNull();
  });

  it("returns null instead of throwing when the read fails (the default by day and time applies)", async () => {
    const store: TodayModeStore = {
      read: async () => {
        throw new Error("db down");
      },
      write: async () => {},
    };
    expect(await readStoredTodayMode(store, USER, () => {})).toBeNull();
  });
});
