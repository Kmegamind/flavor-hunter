import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import type { AppEventRow, EventStore } from "../events/log-event";

import { recordTodayOpened } from "./opened";

const USER = "00000000-0000-4000-8000-000000000001";

function memoryEvents(): EventStore & { rows: AppEventRow[] } {
  const rows: AppEventRow[] = [];
  return {
    rows,
    async lastEvent() {
      return null;
    },
    async insert(row) {
      rows.push(row);
    },
  };
}

describe("today_opened", () => {
  it("logs today_opened with has_picks for the signed-in user", async () => {
    const events = memoryEvents();
    expect(await recordTodayOpened(events, USER, { hasPicks: false })).toBe(true);
    expect(events.rows.map((r) => [r.user_id, r.event_name, r.props])).toEqual([[USER, "today_opened", { has_picks: false }]]);
  });

  it("never throws: a lost event never keeps the user from Today", async () => {
    const failing: EventStore = {
      async lastEvent() {
        throw new Error("down");
      },
      async insert() {
        throw new Error("down");
      },
    };
    const warn = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await recordTodayOpened(failing, USER, { hasPicks: false })).toBe(false);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
