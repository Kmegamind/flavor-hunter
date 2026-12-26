/**
 * Dish-form icons from `eat_format` (issue #285; AC-02-38, AC-11-42; DESIGN 4.6 step 1, signed off 2026-12-24).
 *
 * Expected public interface of ./dish-form-icon.ts (the implementer may add more, not less):
 *   EAT_FORMAT_ICONS: Readonly<Record<string, string>>   eat_format value -> Fluent Flat file name, exactly 14 keys
 *   dishFormIconSrc(eatFormat: string | null | undefined): string   the image URL, `/dish-forms/<file>`; the plate
 *                                                                    icon for null, undefined or an unknown value
 *
 * The 14 values are read from the pipeline's dbt test (the enum `dbt build` enforces), not copied; the app column's
 * check constraint (supabase/migrations) must say the same. The vendored files live in apps/web/public/dish-forms/
 * with the MIT licence and a SOURCE.md row each (DESIGN 4.6; decisions.md 2026-12-21).
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { DESIGN_EAT_FORMAT_ICONS, DESIGN_PLATE_ICON, DISH_FORMS_URL } from "../../../tests/dish-forms/design-table";

const repo = path.resolve(__dirname, "../../../../..");
const DBT_ENUM_TEST = path.join(repo, "pipeline/dbt/tests/relabel/assert_relabel_eat_format_in_enum.sql");
const MIGRATION = path.join(repo, "supabase/migrations/20261224200000_relabel_catalog.sql");
const ICON_DIR = path.join(repo, "apps/web/public/dish-forms");

/** The quoted values inside the first `not in (...)` / `in (...)` list after `anchor` in a SQL file. */
function sqlInList(file: string, anchor: RegExp): string[] {
  const sql = readFileSync(file, "utf8");
  const start = sql.search(anchor);
  expect(start, `${path.basename(file)} has no ${anchor}`).toBeGreaterThanOrEqual(0);
  const list = /\bin\s*\(([^)]*)\)/.exec(sql.slice(start));
  expect(list, `no in (...) list after ${anchor}`).not.toBeNull();
  return [...list![1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();
}

/** The eat_format enum the pipeline enforces (dbt error-severity test, AC-11-42). */
const PIPELINE_EAT_FORMATS = sqlInList(DBT_ENUM_TEST, /eat_format::text\s+not\s+in/);

/** The module under test, loaded per test so a missing module fails each test with one clear line. */
async function load(): Promise<typeof import("./dish-form-icon")> {
  try {
    return await import("./dish-form-icon");
  } catch (e) {
    throw new Error(`src/features/dish-card/dish-form-icon.ts is missing or broken (issue #285): ${String(e)}`);
  }
}

describe("the eat_format enum (read from the pipeline, not copied)", () => {
  it("has 14 values in the dbt test, and the public.dishes check constraint has the same 14", () => {
    expect(PIPELINE_EAT_FORMATS).toHaveLength(14);
    expect(sqlInList(MIGRATION, /constraint dishes_eat_format_check/)).toEqual(PIPELINE_EAT_FORMATS);
  });

  it("is the value list of the signed-off DESIGN 4.6 table (the spec this test copies)", () => {
    expect(Object.keys(DESIGN_EAT_FORMAT_ICONS).sort()).toEqual(PIPELINE_EAT_FORMATS);
  });
});

describe("EAT_FORMAT_ICONS (DESIGN 4.6 step 1, AC-02-38)", () => {
  it("has exactly 14 keys, equal to the pipeline's eat_format enum", async () => {
    const { EAT_FORMAT_ICONS } = await load();
    expect(Object.keys(EAT_FORMAT_ICONS).sort()).toEqual(PIPELINE_EAT_FORMATS);
  });

  it.each(Object.entries(DESIGN_EAT_FORMAT_ICONS))("maps %s to %s", async (eatFormat, file) => {
    const { EAT_FORMAT_ICONS, dishFormIconSrc } = await load();
    expect(EAT_FORMAT_ICONS[eatFormat]).toBe(file);
    expect(dishFormIconSrc(eatFormat)).toBe(`${DISH_FORMS_URL}/${file}`);
  });

  it("uses Oden for skewer_handheld: a form, never a country (DESIGN 4.6)", async () => {
    const { dishFormIconSrc } = await load();
    expect(dishFormIconSrc("skewer_handheld")).toBe(`${DISH_FORMS_URL}/oden_flat.svg`);
  });
});

describe("dishFormIconSrc fallback (DESIGN 4.6 fallback order, AC-02-38)", () => {
  const plate = `${DISH_FORMS_URL}/${DESIGN_PLATE_ICON}`;

  it("gives the plate icon when eat_format is null or undefined (not yet published)", async () => {
    const { dishFormIconSrc } = await load();
    expect(dishFormIconSrc(null)).toBe(plate);
    expect(dishFormIconSrc(undefined)).toBe(plate);
  });

  it("gives the plate icon to desserts and plain breads and pastries, which have no eat_format value", async () => {
    const { dishFormIconSrc } = await load();
    // Retired ~31-form names and plausible dessert or bread words: none is a value, all take the plate (DESIGN 4.6).
    for (const notAValue of ["dessert", "bread_pastry", "cake", "ice_cream", "croissant", "shortcake", "cut_of_meat"]) {
      expect(dishFormIconSrc(notAValue), notAValue).toBe(plate);
    }
  });

  it("never throws and gives the plate icon for any unknown value, including object-prototype names", async () => {
    const { dishFormIconSrc } = await load();
    for (const odd of ["", " ", "Rice_Plate", "rice_plate ", "constructor", "toString", "__proto__", "hasOwnProperty"]) {
      expect(() => dishFormIconSrc(odd), JSON.stringify(odd)).not.toThrow();
      expect(dishFormIconSrc(odd), JSON.stringify(odd)).toBe(plate);
    }
  });
});

describe("vendored Fluent Emoji files (DESIGN 4.6: Flat SVG, MIT, LICENSE and SOURCE.md, no npm package)", () => {
  const files = [...new Set([...Object.values(DESIGN_EAT_FORMAT_ICONS), DESIGN_PLATE_ICON])].sort();

  it.each(files)("%s exists in apps/web/public/dish-forms and is an SVG", (file) => {
    const full = path.join(ICON_DIR, file);
    expect(existsSync(full), `missing ${path.relative(repo, full)}`).toBe(true);
    const svg = readFileSync(full, "utf8");
    expect(svg).toMatch(/^\s*(<\?xml[^>]*>\s*)?<svg[\s>]/);
    expect(svg).toMatch(/<\/svg>\s*$/);
  });

  it("every file the code references exists", async () => {
    const { EAT_FORMAT_ICONS, dishFormIconSrc } = await load();
    const referenced = new Set([...Object.values(EAT_FORMAT_ICONS), path.basename(dishFormIconSrc(null))]);
    for (const file of referenced) expect(existsSync(path.join(ICON_DIR, file)), file).toBe(true);
  });

  it("vendors only the mapped icons: no retired ~31-form icon is kept", () => {
    expect(existsSync(ICON_DIR), "apps/web/public/dish-forms is missing").toBe(true);
    const svgs = readdirSync(ICON_DIR).filter((f) => f.endsWith(".svg")).sort();
    expect(svgs).toEqual(files);
  });

  it("keeps the MIT licence with Microsoft's copyright line next to the files", () => {
    const licence = path.join(ICON_DIR, "LICENSE");
    expect(existsSync(licence), "missing apps/web/public/dish-forms/LICENSE").toBe(true);
    const text = readFileSync(licence, "utf8");
    expect(text).toContain("MIT License");
    expect(text).toContain("Copyright (c) Microsoft Corporation");
  });

  it("has a SOURCE.md naming the repo, the licence and a row for every file", () => {
    const source = path.join(ICON_DIR, "SOURCE.md");
    expect(existsSync(source), "missing apps/web/public/dish-forms/SOURCE.md").toBe(true);
    const text = readFileSync(source, "utf8");
    expect(text).toContain("https://github.com/microsoft/fluentui-emoji");
    expect(text).toMatch(/\bMIT\b/);
    for (const file of files) expect(text, `SOURCE.md has no row for ${file}`).toContain(file);
  });
});
