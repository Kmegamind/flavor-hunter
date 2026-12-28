/**
 * AC-09-08: signed-in user A cannot read, add, change or delete any of user B's rows through the Data API, in
 * every user table (discovered from the catalog; see helpers.ts). Positive controls (B reads its own row, A
 * changes its own row) prove the API path works, so a denial is RLS and not a broken request.
 * Runs against the local Supabase stack; skipped without one unless FH_REQUIRE_SUPABASE_TESTS=1.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  API_SCHEMAS,
  apiClient,
  connectDb,
  deleteTestUserRows,
  discoverUserTables,
  hasStack,
  insertAsOwner,
  required,
  RLS_EXCEPTIONS,
  rowsOf,
  signedInClient,
  TEST_USERS,
  USER_TABLE_FIXTURES,
  type UserTable,
} from "./helpers";

const A = TEST_USERS.A.id;
const B = TEST_USERS.B.id;
const RLS_DENIED = "42501"; // insufficient_privilege: a row violates a WITH CHECK policy

describe("two-user isolation", () => {
  it.runIf(required)("the local stack is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY unset or not local").toBe(true);
  });

  describe.runIf(hasStack)("on the local stack", () => {
    let db: pg.Client;
    let asA: SupabaseClient;
    let asB: SupabaseClient;
    let tables: UserTable[] = [];

    beforeAll(async () => {
      db = await connectDb();
      tables = await discoverUserTables(db);
      [asA, asB] = await Promise.all([signedInClient("A"), signedInClient("B")]);
    });
    afterAll(async () => {
      for (const t of tables) await deleteTestUserRows(db, t);
      await db?.end();
    });

    it("finds user tables to test, each with a fixture", () => {
      const found = tables.map((t) => t.qualified);
      expect(found).toContain("public.profiles");
      expect(found.filter((q) => !(q in USER_TABLE_FIXTURES))).toEqual([]);
    });

    // One block per table known when the file is collected; rls-coverage.test.ts fails if a discovered table has no
    // fixture, so this list and the catalog cannot drift apart unnoticed.
    describe.each(Object.keys(USER_TABLE_FIXTURES))("%s", (qualified) => {
      const fixture = USER_TABLE_FIXTURES[qualified];
      const [schema, name] = qualified.split(".");
      const table: UserTable = { schema, name, qualified };
      const viaApi = API_SCHEMAS.includes(schema);
      const from = (client: SupabaseClient) => client.schema(schema).from(name);
      // AC-08-28: a table in RLS_EXCEPTIONS refuses the listed commands even on the user's own rows.
      const noUser: readonly string[] = RLS_EXCEPTIONS[qualified]?.noUserCommands ?? [];

      // Fresh rows for A and B before every test, written as the database owner (bypasses RLS).
      // A child table's fixture first resets the parent rows it points at (deleting them also deletes its rows).
      beforeEach(async () => {
        await deleteTestUserRows(db, table);
        for (const user of [A, B]) {
          for (const parent of fixture.parents?.(user) ?? []) {
            const [pSchema, pName] = parent.table.split(".");
            const pTable: UserTable = { schema: pSchema, name: pName, qualified: parent.table };
            await deleteTestUserRows(db, pTable, [user]);
            await insertAsOwner(db, pTable, parent.row);
          }
        }
        await insertAsOwner(db, table, fixture.row(A));
        await insertAsOwner(db, table, fixture.row(B));
      });

      async function expectBUnchanged(before: unknown[]) {
        expect(await rowsOf(db, table, B)).toEqual(before);
      }

      it.runIf(viaApi)("positive control: B reads its own row, A reads only its own", async () => {
        const own = await from(asB).select("*").eq("user_id", B);
        expect(own.error).toBeNull();
        expect(own.data).toHaveLength(1);

        const all = await from(asA).select("*");
        expect(all.error).toBeNull();
        expect(all.data!.length).toBeGreaterThan(0);
        expect(all.data!.every((r) => r.user_id === A)).toBe(true);
      });

      it("A cannot read B's rows", async () => {
        const res = await from(asA).select("*").eq("user_id", B);
        expect(res.error !== null || res.data!.length === 0).toBe(true);
      });

      it("A cannot insert a row owned by B", async () => {
        await deleteTestUserRows(db, table); // no existing row, so only RLS can refuse the insert
        const res = await from(asA).insert(fixture.row(B));
        expect(res.error).not.toBeNull();
        if (viaApi) expect(res.error?.code).toBe(RLS_DENIED);
        expect(await rowsOf(db, table, B)).toEqual([]);
      });

      it("A cannot upsert over B's row", async () => {
        const before = await rowsOf(db, table, B);
        const res = await from(asA).upsert({ ...fixture.row(B), ...fixture.patch });
        expect(res.error).not.toBeNull();
        await expectBUnchanged(before);
      });

      it("A cannot change B's rows", async () => {
        const before = await rowsOf(db, table, B);
        const res = await from(asA).update(fixture.patch).eq("user_id", B).select();
        expect(res.error !== null || res.data!.length === 0).toBe(true);
        await expectBUnchanged(before);
      });

      it.runIf(viaApi && noUser.includes("UPDATE"))("A cannot change its own row (RLS_EXCEPTIONS)", async () => {
        const before = await rowsOf(db, table, A);
        const res = await from(asA).update(fixture.patch).eq("user_id", A).select();
        expect(res.error?.code).toBe(RLS_DENIED);
        expect(await rowsOf(db, table, A)).toEqual(before);
      });

      it.runIf(viaApi && noUser.includes("DELETE"))("A cannot delete its own row (RLS_EXCEPTIONS)", async () => {
        const before = await rowsOf(db, table, A);
        const res = await from(asA).delete().eq("user_id", A).select();
        expect(res.error?.code).toBe(RLS_DENIED);
        expect(await rowsOf(db, table, A)).toEqual(before);
      });

      it.runIf(viaApi && !noUser.includes("UPDATE"))("positive control: A can change its own row", async () => {
        const res = await from(asA).update(fixture.patch).eq("user_id", A).select();
        expect(res.error).toBeNull();
        expect(res.data).toHaveLength(1);
      });

      it("A cannot hand its own row to B", async () => {
        await deleteTestUserRows(db, table, [B]);
        const res = await from(asA).update({ user_id: B }).eq("user_id", A).select();
        expect(res.error !== null || res.data!.length === 0).toBe(true);
        if (viaApi) expect(res.error?.code).toBe(RLS_DENIED);
        expect(await rowsOf(db, table, B)).toEqual([]);
        expect(await rowsOf(db, table, A)).toHaveLength(1);
      });

      it("A cannot delete B's rows", async () => {
        const before = await rowsOf(db, table, B);
        const res = await from(asA).delete().eq("user_id", B).select();
        expect(res.error !== null || res.data!.length === 0).toBe(true);
        await expectBUnchanged(before);
      });

      it("a signed-out visitor reads nothing and changes nothing", async () => {
        const anon = apiClient();
        const before = await rowsOf(db, table, B);
        const read = await from(anon).select("*");
        expect(read.error !== null || read.data!.length === 0).toBe(true);
        const ins = await from(anon).insert(fixture.row(B));
        expect(ins.error).not.toBeNull();
        await from(anon).update(fixture.patch).eq("user_id", B);
        await from(anon).delete().eq("user_id", B);
        await expectBUnchanged(before);
      });
    });
  });
});
