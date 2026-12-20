/**
 * Issue #101: GET / PUT /api/recipe/state, the Recipe screen's servings and ticks per dish per day (docs/features/08-ai.md
 * AC-08-18, AC-08-19). The store is in memory here; tests/db covers the table's row level security.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { isLocalDay, recipeStateGet, recipeStatePut, type RecipeStateDeps, type RecipeStateRow } from "./state";

const USER = "00000000-0000-4000-a000-00000000000a";
const NOW = new Date("2026-12-20T03:00:00Z");
let rows: RecipeStateRow[];

function deps(overrides: Partial<RecipeStateDeps> = {}): RecipeStateDeps {
  return {
    userId: async () => USER,
    now: () => NOW,
    read: async (userId, dishId, day) => rows.find((r) => r.userId === userId && r.dishId === dishId && r.day === day) ?? null,
    write: async (row) => {
      rows = [...rows.filter((r) => !(r.userId === row.userId && r.dishId === row.dishId && r.day === row.day)), row];
    },
    ...overrides,
  };
}

beforeEach(() => {
  rows = [];
});

const get = (q: string) => new Request(`http://localhost/api/recipe/state?${q}`);
const put = (body: unknown) => new Request("http://localhost/api/recipe/state", { method: "PUT", body: JSON.stringify(body) });

describe("local day", () => {
  it("accepts the user's local date within a day of the server's", () => {
    expect(isLocalDay("2026-12-20", NOW)).toBe(true);
    expect(isLocalDay("2026-12-19", NOW)).toBe(true);
    expect(isLocalDay("2026-12-21", NOW)).toBe(true);
    expect(isLocalDay("2026-12-23", NOW)).toBe(false);
    expect(isLocalDay("2026-13-01", NOW)).toBe(false);
    expect(isLocalDay("20261220", NOW)).toBe(false);
  });
});

describe("ticks persist for that dish for the day (AC-08-19)", () => {
  it("saves and reads back servings and ticks", async () => {
    const saved = await recipeStatePut(put({ dishId: "D-1", day: "2026-12-20", servings: 4, ticks: ["i:0", "s:2"] }), deps());
    expect(saved.status).toBe(200);
    const res = await recipeStateGet(get("dishId=D-1&day=2026-12-20"), deps());
    expect(await res.json()).toEqual({ state: { servings: 4, ticks: ["i:0", "s:2"], adjustments: [] } });
  });

  it("starts empty on another day and for another dish", async () => {
    await recipeStatePut(put({ dishId: "D-1", day: "2026-12-20", servings: 3, ticks: ["i:1"] }), deps());
    expect(await (await recipeStateGet(get("dishId=D-1&day=2026-12-21"), deps())).json()).toEqual({ state: null });
    expect(await (await recipeStateGet(get("dishId=D-2&day=2026-12-20"), deps())).json()).toEqual({ state: null });
  });

  it("removes duplicate ticks and keeps them sorted", async () => {
    await recipeStatePut(put({ dishId: "D-1", day: "2026-12-20", servings: 2, ticks: ["s:1", "i:0", "s:1"] }), deps());
    expect(rows[0].ticks).toEqual(["i:0", "s:1"]);
  });

  it("refuses bad input", async () => {
    for (const body of [
      { dishId: "D-1", day: "2026-12-20", servings: 0, ticks: [] },
      { dishId: "D-1", day: "2026-12-20", servings: 13, ticks: [] },
      { dishId: "D-1", day: "2026-12-20", servings: 2, ticks: ["x:1"] },
      { dishId: "D-1", day: "2026-12-20", servings: 2, ticks: "i:0" },
      { dishId: "D-1", day: "2027-02-01", servings: 2, ticks: [] },
      { dishId: "", day: "2026-12-20", servings: 2, ticks: [] },
    ]) {
      expect((await recipeStatePut(put(body), deps())).status, JSON.stringify(body)).toBe(400);
    }
    expect((await recipeStateGet(get("dishId=D-1"), deps())).status).toBe(400);
    expect(rows).toEqual([]);
  });

  it("401 when signed out", async () => {
    expect((await recipeStateGet(get("dishId=D-1&day=2026-12-20"), deps({ userId: async () => null }))).status).toBe(401);
    expect((await recipeStatePut(put({ dishId: "D-1", day: "2026-12-20", servings: 2, ticks: [] }), deps({ userId: async () => null }))).status).toBe(401);
  });

  it("503 without internals when the store fails", async () => {
    const res = await recipeStatePut(
      put({ dishId: "D-1", day: "2026-12-20", servings: 2, ticks: [] }),
      deps({
        write: async () => {
          throw new Error("password=secret");
        },
      }),
    );
    expect(res.status).toBe(503);
    expect(await res.text()).not.toContain("secret");
  });
});

describe("applied recipe changes persist for that dish for the day (issue 102, AC-08-17)", () => {
  const changes = [
    { kind: "chip", chip: "quicker" },
    { kind: "text", text: "with tofu" },
  ];

  it("saves and reads back the applied changes", async () => {
    const body = { dishId: "D-1", day: "2026-12-20", servings: 2, ticks: [], adjustments: changes };
    expect((await recipeStatePut(put(body), deps())).status).toBe(200);
    const res = await recipeStateGet(get("dishId=D-1&day=2026-12-20"), deps());
    expect(await res.json()).toEqual({ state: { servings: 2, ticks: [], adjustments: changes } });
  });

  it("a save without changes leaves the stored ones alone", async () => {
    await recipeStatePut(put({ dishId: "D-1", day: "2026-12-20", servings: 2, ticks: [], adjustments: changes }), deps());
    await recipeStatePut(put({ dishId: "D-1", day: "2026-12-20", servings: 3, ticks: ["i:0"] }), deps());
    expect(rows[0].adjustments).toBeUndefined();
  });

  it("refuses bad changes", async () => {
    for (const adjustments of ["quicker", [{ kind: "chip", chip: "deep_fried" }], [changes[0], changes[0]]]) {
      const body = { dishId: "D-1", day: "2026-12-20", servings: 2, ticks: [], adjustments };
      expect((await recipeStatePut(put(body), deps())).status, JSON.stringify(adjustments)).toBe(400);
    }
    expect(rows).toEqual([]);
  });

  it("reads a row without changes as no changes", async () => {
    rows = [{ userId: USER, dishId: "D-1", day: "2026-12-20", servings: 2, ticks: [] }];
    const res = await recipeStateGet(get("dishId=D-1&day=2026-12-20"), deps());
    expect(await res.json()).toEqual({ state: { servings: 2, ticks: [], adjustments: [] } });
  });
});
