import { describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import type { AppEventRow } from "../events/log-event";
import { consentToStudy, currentParticipant, parseStudyId, withdrawFromStudy, type StudyStore } from "./study";

const ID = "6f1c2a4e-8b3d-4c5e-9a7f-0123456789ab";
const NOW = new Date("2026-12-19T10:00:00.000Z");

/** In-memory StudyStore: participants and events, as the database tables would hold them. */
function memoryStudy(initial: string[] = []) {
  const participants = new Set(initial);
  const events: AppEventRow[] = [];
  let failEvents = false;
  const store: StudyStore = {
    async createParticipant() {
      participants.add(ID);
      return ID;
    },
    async hasParticipant(studyId) {
      return participants.has(studyId);
    },
    async deleteParticipant(studyId) {
      participants.delete(studyId);
      for (let i = events.length - 1; i >= 0; i--) if (events[i].user_id === studyId) events.splice(i, 1);
    },
    events: {
      async lastEvent() {
        return null;
      },
      async insert(row) {
        if (failEvents) throw new Error("event store down");
        events.push(row);
      },
    },
  };
  return {
    store,
    participants,
    events,
    failEvents: () => {
      failEvents = true;
    },
  };
}

const deps = { now: () => NOW, newId: () => "00000000-0000-4000-b000-000000000001", appVersion: "0.1.0" };

describe("parseStudyId", () => {
  it("accepts a random (v4) uuid, in any case", () => {
    expect(parseStudyId(ID)).toBe(ID);
    expect(parseStudyId(ID.toUpperCase())).toBe(ID);
  });
  it.each([undefined, null, "", "not-a-uuid", `${ID} `, "00000000-0000-0000-0000-000000000000"])(
    "refuses %j",
    (value) => expect(parseStudyId(value)).toBeNull(),
  );
});

describe("consentToStudy (AC-11-29)", () => {
  it("creates one participant and logs study_started with the study id only", async () => {
    const s = memoryStudy();
    const id = await consentToStudy(s.store, null, deps);
    expect(id).toBe(ID);
    expect([...s.participants]).toEqual([ID]);
    expect(s.events).toHaveLength(1);
    expect(s.events[0]).toMatchObject({ user_id: ID, event_name: "study_started", props: { study_id: ID } });
  });

  it("reuses the participant a returning rater already has, without a second row or event", async () => {
    const s = memoryStudy([ID]);
    expect(await consentToStudy(s.store, ID, deps)).toBe(ID);
    expect([...s.participants]).toEqual([ID]);
    expect(s.events).toEqual([]);
  });

  it("starts a new participant when the remembered id was withdrawn or is not an id", async () => {
    const s = memoryStudy();
    expect(await consentToStudy(s.store, "forged", deps)).toBe(ID);
    expect([...s.participants]).toEqual([ID]);
    expect(s.events).toHaveLength(1);
  });

  it("leaves nothing stored when study_started cannot be logged", async () => {
    const s = memoryStudy();
    s.failEvents();
    await expect(consentToStudy(s.store, null, deps)).rejects.toThrow("event store down");
    expect([...s.participants]).toEqual([]);
  });
});

describe("currentParticipant", () => {
  it("returns the id of an existing participant", async () => {
    expect(await currentParticipant(memoryStudy([ID]).store, ID)).toBe(ID);
  });
  it("returns null for an unknown, withdrawn or malformed id, or none", async () => {
    const { store } = memoryStudy();
    expect(await currentParticipant(store, ID)).toBeNull();
    expect(await currentParticipant(store, "x")).toBeNull();
    expect(await currentParticipant(store, undefined)).toBeNull();
  });
});

describe("withdrawFromStudy (AC-11-33)", () => {
  it("deletes the participant and every study row with its id", async () => {
    const s = memoryStudy();
    await consentToStudy(s.store, null, deps);
    expect(await withdrawFromStudy(s.store, ID)).toBe(true);
    expect([...s.participants]).toEqual([]);
    expect(s.events).toEqual([]);
  });
  it("does nothing without a valid study id", async () => {
    const s = memoryStudy([ID]);
    expect(await withdrawFromStudy(s.store, undefined)).toBe(false);
    expect(await withdrawFromStudy(s.store, "nope")).toBe(false);
    expect([...s.participants]).toEqual([ID]);
  });
});
