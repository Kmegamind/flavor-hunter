import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// Every module under src/server/ must contain `import "server-only"`, so that importing it
// from a client component fails `next build` instead of shipping secrets to the browser.
const SERVER_DIR = __dirname;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    const isSource = /\.(ts|tsx)$/.test(entry.name);
    const isTest = /\.test\.(ts|tsx)$/.test(entry.name);
    return isSource && !isTest ? [path] : [];
  });
}

describe("src/server guard", () => {
  const files = sourceFiles(SERVER_DIR);

  it("covers the env module and the Supabase server clients", () => {
    const names = files.map((f) => relative(SERVER_DIR, f)).sort();
    expect(names).toEqual(
      expect.arrayContaining(["env.ts", "supabase/admin.ts", "supabase/server.ts"]),
    );
  });

  it.each(files.map((f) => [relative(SERVER_DIR, f), f]))(
    "%s imports server-only",
    (_name, file) => {
      expect(readFileSync(file, "utf8")).toMatch(/^import ["']server-only["'];?$/m);
    },
  );
});
