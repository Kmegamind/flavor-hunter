/**
 * Issue #56: the rows of "Your top 3 dishes" (AC-01-11..15): resolved dishes, pending lookups, "Which one?" and
 * failed lookups; at most 3 rows; only resolved dishes are favourites.
 */
import { describe, expect, it } from "vitest";

import type { FavouriteCard } from "./card";
import {
  addPending,
  addResolved,
  canAddMore,
  favouritesOf,
  isComplete,
  removeRow,
  resolveRow,
  updateRow,
  type Row,
} from "./rows";

const card = (dishId: string, name = dishId): FavouriteCard => ({
  favourite: { dishId },
  name,
  variantLabel: null,
  place: null,
  tileHue: 0,
  words: [],
});

describe("favourites rows", () => {
  it("adds resolved dishes and pending lookups in order; only resolved ones are favourites (AC-01-12)", () => {
    let rows: Row[] = [];
    rows = addResolved(rows, "a", card("D1"));
    rows = addPending(rows, "b", "Grandma soup");
    rows = addResolved(rows, "c", card("D2"));
    expect(rows.map((r) => r.status)).toEqual(["resolved", "pending", "resolved"]);
    expect(favouritesOf(rows)).toEqual([{ dishId: "D1" }, { dishId: "D2" }]);
    expect(isComplete(rows)).toBe(false);
  });

  it("holds at most 3 rows; a 4th is not added (AC-01-15)", () => {
    let rows: Row[] = [];
    for (const id of ["D1", "D2", "D3"]) rows = addResolved(rows, id, card(id));
    expect(canAddMore(rows)).toBe(false);
    expect(isComplete(rows)).toBe(true);
    expect(addResolved(rows, "x", card("D4"))).toBe(rows);
    expect(addPending(rows, "y", "more")).toBe(rows);
  });

  it("a pending row takes a place, so 2 dishes + 1 lookup hide the search but cannot continue", () => {
    let rows: Row[] = [];
    rows = addResolved(rows, "a", card("D1"));
    rows = addResolved(rows, "b", card("D2"));
    rows = addPending(rows, "c", "Grandma soup");
    expect(canAddMore(rows)).toBe(false);
    expect(isComplete(rows)).toBe(false);
  });

  it("ignores the same dish twice", () => {
    const rows = addResolved([], "a", card("D1"));
    expect(addResolved(rows, "b", card("D1"))).toBe(rows);
  });

  it("a lookup that resolves to a dish already chosen drops its own row", () => {
    let rows: Row[] = addResolved([], "a", card("D1"));
    rows = addPending(rows, "b", "adobo");
    rows = resolveRow(rows, "b", card("D1"));
    expect(rows.map((r) => r.id)).toEqual(["a"]);
  });

  it("resolves, updates and removes rows by id; a late result for a removed row changes nothing (AC-01-13, AC-01-14)", () => {
    let rows: Row[] = addPending([], "b", "sinig");
    rows = updateRow(rows, "b", { id: "b", status: "failed", text: "sinig", pick: null });
    expect(rows[0].status).toBe("failed");
    rows = resolveRow(rows, "b", card("D9", "Sinigang"));
    expect(rows[0]).toEqual({ id: "b", status: "resolved", card: card("D9", "Sinigang") });
    rows = removeRow(rows, "b");
    expect(rows).toEqual([]);
    expect(resolveRow(rows, "b", card("D9"))).toBe(rows);
    expect(updateRow(rows, "b", { id: "b", status: "pending", text: "x", pick: null })).toBe(rows);
  });

  it("treats two looked-up dishes with the same name as the same dish, and the same typed text twice as one lookup", () => {
    const custom = (id: string, name: string): FavouriteCard => ({ ...card("x", name), favourite: { customDishId: id } });
    let rows: Row[] = addResolved([], "a", custom("c1", "Grandma soup"));
    rows = addPending(rows, "b", "grandma soup ");
    expect(rows.map((r) => r.id)).toEqual(["a"]);
    rows = addPending(rows, "c", "Grandma's soup");
    rows = resolveRow(rows, "c", custom("c2", "Grandma  Soup"));
    expect(rows.map((r) => r.id)).toEqual(["a"]);
    expect(addPending(addPending([], "d", "pancit"), "e", "Pancit").map((r) => r.id)).toEqual(["d"]);
  });
});

