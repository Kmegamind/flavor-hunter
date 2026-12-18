/**
 * Issue #52: reading whole catalog tables through the Data API (paged, since a select returns at most 1000 rows)
 * and the shared in-process cache of what was read.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { cached, PAGE_SIZE, readAll, readOptional, type CatalogReader } from "./catalog";

/** A fake Supabase client serving `rows` of one table in ranges, recording each call. */
function fakeClient(rows: Record<string, unknown>[], failAt?: number) {
  const calls: { table: string; columns: string; order: string[]; from: number; to: number }[] = [];
  const client: CatalogReader = {
    from(table) {
      return {
        select(columns) {
          const order: string[] = [];
          const query = {
            order(column: string) {
              order.push(column);
              return query;
            },
            async range(from: number, to: number) {
              calls.push({ table, columns, order: [...order], from, to });
              if (failAt !== undefined && from >= failAt) return { data: null, error: { message: "boom" } };
              return { data: rows.slice(from, to + 1), error: null };
            },
          };
          return query;
        },
      };
    },
  };
  return { client, calls };
}

describe("readAll", () => {
  it("reads every page until a short page", async () => {
    const rows = Array.from({ length: PAGE_SIZE * 2 + 3 }, (_, i) => ({ id: i }));
    const { client, calls } = fakeClient(rows);
    const out = await readAll(client, "dish_aliases", "id", ["dish_id", "alias_norm"]);
    expect(out).toHaveLength(rows.length);
    expect(calls.map((c) => [c.from, c.to])).toEqual([
      [0, PAGE_SIZE - 1],
      [PAGE_SIZE, 2 * PAGE_SIZE - 1],
      [2 * PAGE_SIZE, 3 * PAGE_SIZE - 1],
    ]);
    // every page is ordered by the whole primary key
    expect(calls.every((c) => c.order.join(",") === "dish_id,alias_norm")).toBe(true);
    expect(calls[0]).toMatchObject({ table: "dish_aliases", columns: "id" });
  });

  it("reads one empty page from an empty table", async () => {
    const { client, calls } = fakeClient([]);
    expect(await readAll(client, "places", "iso2", ["iso2"])).toEqual([]);
    expect(calls).toHaveLength(1);
  });

  it("fails loudly instead of returning part of a table", async () => {
    const { client } = fakeClient(Array.from({ length: PAGE_SIZE + 5 }, (_, i) => ({ id: i })), PAGE_SIZE);
    await expect(readAll(client, "dishes", "id", ["id"])).rejects.toThrow("reading dishes failed: boom");
  });
});

describe("readOptional (issue #176)", () => {
  /** A client whose every read fails with `error`. */
  const failing = (error: { message: string; code?: string }): CatalogReader => ({
    from: () => ({
      select: () => {
        const query = { order: () => query, range: async () => ({ data: null, error }) };
        return query;
      },
    }),
  });

  it("reads a table that exists like readAll", async () => {
    const { client } = fakeClient([{ id: 1 }, { id: 2 }]);
    expect(await readOptional(client, "dish_search_names", "id", ["dish_id", "name_norm"])).toEqual([{ id: 1 }, { id: 2 }]);
  });

  it("reads a table that does not exist yet as empty", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const missing = failing({ code: "PGRST205", message: "Could not find the table 'public.dish_search_names'" });
    expect(await readOptional(missing, "dish_search_names", "id", ["dish_id"])).toEqual([]);
    expect(await readOptional(failing({ code: "42P01", message: "relation does not exist" }), "t", "id", ["id"])).toEqual(
      [],
    );
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("still fails loudly on any other error", async () => {
    await expect(readOptional(failing({ code: "42501", message: "denied" }), "t", "id", ["id"])).rejects.toThrow(
      "reading t failed: denied",
    );
  });
});

describe("cached", () => {
  it("loads once and shares the result until it expires", async () => {
    let now = 0;
    const load = vi.fn(async () => ({ n: load.mock.calls.length }));
    const get = cached(load, 1000, () => now);
    expect(await get()).toEqual({ n: 1 });
    expect(await Promise.all([get(), get()])).toEqual([{ n: 1 }, { n: 1 }]);
    expect(load).toHaveBeenCalledTimes(1);
    now = 1001;
    expect(await get()).toEqual({ n: 2 });
  });

  it("forgets a failed load so the next call tries again", async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error("down")).mockResolvedValueOnce("ok");
    const get = cached(load, 1000, () => 0);
    await expect(get()).rejects.toThrow("down");
    expect(await get()).toBe("ok");
  });
});
