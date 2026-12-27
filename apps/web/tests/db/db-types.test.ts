/**
 * Issue #265: src/server/db/types.ts is regenerated from the local stack (no hand edits), so it names exactly the
 * tables, views and columns the migrations create in the `public` schema, including the #247 answer-scale columns
 * (AC-12-02, AC-11-48) and the #258 relabel columns on public.dishes (AC-11-44, AC-11-45, AC-11-42).
 *
 * The test reads types.ts with the TypeScript parser (Database.public.Tables / Views, each `Row`) and compares every
 * table and view with information_schema on the local stack (after `npm run db:reset`, the stack has every migration).
 * Read-only: it writes nothing. Runs against the local Supabase stack; skipped without one unless
 * FH_REQUIRE_SUPABASE_TESTS=1.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type pg from "pg";
import ts from "typescript";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { connectDb, hasStack, required } from "./helpers";

const TYPES_FILE = fileURLToPath(new URL("../../src/server/db/types.ts", import.meta.url));

type Columns = Record<string, string[]>;

function nameOf(n: ts.PropertyName): string {
  return ts.isStringLiteral(n) || ts.isIdentifier(n) ? n.text : n.getText();
}
function member(lit: ts.TypeLiteralNode, name: string): ts.TypeNode | undefined {
  for (const m of lit.members) if (ts.isPropertySignature(m) && m.name && nameOf(m.name) === name) return m.type;
  return undefined;
}
function literal(t: ts.TypeNode | undefined, what: string): ts.TypeLiteralNode {
  if (!t || !ts.isTypeLiteralNode(t)) throw new Error(`types.ts: ${what} is not an object type`);
  return t;
}

/** `{ table: [Row columns] }` for Database.public[kind] in the generated file. */
function generated(kind: "Tables" | "Views"): Columns {
  const src = ts.createSourceFile(TYPES_FILE, readFileSync(TYPES_FILE, "utf8"), ts.ScriptTarget.Latest, true);
  const db = src.statements.find((s): s is ts.TypeAliasDeclaration => ts.isTypeAliasDeclaration(s) && s.name.text === "Database");
  if (!db) throw new Error("types.ts: no `Database` type");
  const pub = literal(member(literal(db.type, "Database"), "public"), "Database.public");
  const group = member(pub, kind);
  const out: Columns = {};
  if (!group || !ts.isTypeLiteralNode(group)) return out; // e.g. Views: { [_ in never]: never }
  for (const m of group.members) {
    if (!ts.isPropertySignature(m) || !m.name) continue;
    const row = literal(member(literal(m.type, `public.${kind}.${nameOf(m.name)}`), "Row"), `${nameOf(m.name)}.Row`);
    out[nameOf(m.name)] = row.members
      .filter(ts.isPropertySignature)
      .map((c) => nameOf(c.name))
      .sort();
  }
  return out;
}

describe("generated Supabase types match the local stack (#265)", () => {
  it.runIf(required)("the local stack is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY unset or not local").toBe(true);
  });

  // Needs no stack: reads types.ts only.
  it("the #247 and #258 columns the app reads are in types.ts", () => {
    const tables = generated("Tables");
    expect(tables.dishes ?? []).toEqual(
      expect.arrayContaining(["is_common_version", "rubric_version", "version_note", "flavour_sources", "sweet_v1"]),
    );
    expect(tables.swipe_actions ?? []).toEqual(expect.arrayContaining(["version_id", "reasons"]));
    expect(tables.feedback ?? []).toEqual(expect.arrayContaining(["version_id", "answer"]));
    expect(tables.user_signals ?? []).toEqual(expect.arrayContaining(["version_id", "chip"]));
    expect(Object.keys(tables)).toEqual(expect.arrayContaining(["user_dish_lists", "user_hidden_tags", "my_versions"]));
  });

  // Needs no stack: reads types.ts only.
  it("#311: user_dish_lists.removal_reason is in types.ts (AC-11-58)", () => {
    expect(generated("Tables").user_dish_lists ?? []).toContain("removal_reason");
  });

  describe.runIf(hasStack)("on the local stack", () => {
    let db: pg.Client;

    beforeAll(async () => {
      db = await connectDb();
    });
    afterAll(async () => {
      await db?.end();
    });

    async function actual(tableType: "BASE TABLE" | "VIEW"): Promise<Columns> {
      const { rows } = await db.query<{ table_name: string; column_name: string }>(
        `select c.table_name, c.column_name
           from information_schema.columns c
           join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name
          where c.table_schema = 'public' and t.table_type = $1
          order by c.table_name, c.column_name`,
        [tableType],
      );
      const out: Columns = {};
      for (const r of rows) (out[r.table_name] ??= []).push(r.column_name);
      for (const k of Object.keys(out)) out[k].sort();
      return out;
    }

    it("every public table has the same columns in types.ts as in the database", async () => {
      expect(generated("Tables")).toEqual(await actual("BASE TABLE"));
    });

    it("every public view has the same columns in types.ts as in the database", async () => {
      expect(generated("Views")).toEqual(await actual("VIEW"));
    });
  });
});
