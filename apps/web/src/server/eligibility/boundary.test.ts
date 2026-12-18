/**
 * Issue #50 (AC-07-17): eligibility comes from one shared server-side entry point; no surface filters on its own.
 * This test scans imports. A file under src/app/ or src/features/ may not import the catalog snapshot or the
 * eligibility function directly (value imports; `import type` is fine): it asks getEligibleDishes() instead.
 * Search (src/server/search/) is an input surface and is not filtered by dietary rules (owner decision, #44), so it
 * must not call the entry point either.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

const SRC = resolve(__dirname, "../..");

/** Modules a surface may not import with a value import (paths relative to src/, without extension). */
const SURFACE_FORBIDDEN = ["server/catalog/snapshot", "engine/eligibility/eligibility", "engine/eligibility/limits"];
/** Folders that hold surfaces: route handlers, pages, server actions and feature code. */
const SURFACE_DIRS = ["app", "features"];

function sourceFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx|mts|js|jsx|mjs)$/.test(entry.name) ? [path] : [];
  });
}

/** Value imports and re-exports in `source`: static `import ... from`, `export ... from`, `import()` and bare imports. */
function valueImports(source: string): string[] {
  const out: string[] = [];
  const statement = /^\s*(import|export)\s+(type\s+)?([^'";]*?)\s*from\s*["']([^"']+)["']/gm;
  for (const m of source.matchAll(statement)) {
    if (m[2]) continue; // `import type ... from` / `export type ... from`
    const clause = m[3].trim();
    // `import { type A, type B } from`: every binding is a type
    const named = clause.match(/^\{([^}]*)\}$/);
    if (named && named[1].split(",").every((b) => b.trim() === "" || /^type\s/.test(b.trim()))) continue;
    out.push(m[4]);
  }
  for (const m of source.matchAll(/^\s*import\s*["']([^"']+)["']/gm)) out.push(m[1]);
  for (const m of source.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g)) out.push(m[1]);
  for (const m of source.matchAll(/\brequire\s*\(\s*["']([^"']+)["']\s*\)/g)) out.push(m[1]);
  return out;
}

/** The import as a path relative to src/ without extension, or null for a package import. */
function resolveFromSrc(file: string, specifier: string): string | null {
  let abs: string;
  if (specifier.startsWith("@/")) abs = join(SRC, specifier.slice(2));
  else if (specifier.startsWith(".")) abs = resolve(dirname(file), specifier);
  else return null;
  return relative(SRC, abs).replace(/\\/g, "/").replace(/\.(ts|tsx|mts|js|jsx|mjs)$/, "").replace(/\/index$/, "");
}

/** `file imports target` lines for every import of `file` that lands on one of `forbidden`. */
function violations(file: string, source: string, forbidden: readonly string[]): string[] {
  return valueImports(source)
    .map((spec) => [spec, resolveFromSrc(file, spec)] as const)
    .filter(([, target]) => target !== null && forbidden.some((f) => target === f || target.startsWith(`${f}/`)))
    .map(([spec]) => `${relative(SRC, file)} imports ${spec}`);
}

describe("eligibility import boundary", () => {
  it("finds the surface folders it guards", () => {
    expect(sourceFiles(join(SRC, "app")).length).toBeGreaterThan(0);
  });

  it("flags a planted direct import of the snapshot or eligible(), and lets type-only imports through", () => {
    const page = join(SRC, "app/(tabs)/today/page.tsx");
    const planted = [
      `import { getCatalogSnapshot } from "../../../server/catalog/snapshot";`,
      `import { eligible } from "@/engine/eligibility/eligibility";`,
      `export { checkLimits } from "@/engine/eligibility/limits.ts";`,
      `const m = await import("@/server/catalog/snapshot");`,
      `import { type CatalogSnapshot } from "@/server/catalog/snapshot";`,
      `import type { EligibilityNote } from "@/engine/eligibility/eligibility";`,
      `import { getEligibleDishes } from "@/server/eligibility/service";`,
    ].join("\n");
    expect(violations(page, planted, SURFACE_FORBIDDEN)).toEqual([
      "app/(tabs)/today/page.tsx imports ../../../server/catalog/snapshot",
      "app/(tabs)/today/page.tsx imports @/engine/eligibility/eligibility",
      "app/(tabs)/today/page.tsx imports @/engine/eligibility/limits.ts",
      "app/(tabs)/today/page.tsx imports @/server/catalog/snapshot",
    ]);
  });

  it("no file under src/app/ or src/features/ imports the catalog snapshot or the eligibility function", () => {
    const found = SURFACE_DIRS.flatMap((d) => sourceFiles(join(SRC, d))).flatMap((file) =>
      violations(file, readFileSync(file, "utf8"), SURFACE_FORBIDDEN),
    );
    expect(found).toEqual([]);
  });

  it("search does not go through the eligibility entry point (owner decision: search is an input surface)", () => {
    const found = sourceFiles(join(SRC, "server/search")).flatMap((file) =>
      violations(file, readFileSync(file, "utf8"), ["server/eligibility"]),
    );
    expect(found).toEqual([]);
  });

  it("the entry point exists where surfaces are told to import it from", async () => {
    const service = await import("./service");
    expect(typeof service.getEligibleDishes).toBe("function");
  });
});
