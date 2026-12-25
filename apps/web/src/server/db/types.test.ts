/**
 * Issue #265: the generated Supabase types (types.ts) are regenerated after #247 and #258.
 *
 * Vitest strips types without checking them, so this test runs the TypeScript compiler (the repo's pinned
 * `typescript`, with the app's tsconfig options) over tests/types/db-types-usage.ts, a probe that uses the #247 answer
 * columns and tables (AC-12-02, AC-11-48) and the #258 version and relabel columns on public.dishes (AC-11-44,
 * AC-11-45, AC-11-42). The probe compiles only with regenerated types. A second check compiles a probe that names a
 * column that does not exist, to prove the first check would catch a missing column.
 * Column-by-column agreement with the local stack is tested in tests/db/db-types.test.ts.
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";
import { describe, expect, it } from "vitest";

const WEB_DIR = fileURLToPath(new URL("../../../", import.meta.url));
const PROBE = join(WEB_DIR, "tests/types/db-types-usage.ts");

function compilerOptions(): ts.CompilerOptions {
  const configPath = join(WEB_DIR, "tsconfig.json");
  const read = ts.readConfigFile(configPath, ts.sys.readFile);
  if (read.error) throw new Error(ts.flattenDiagnosticMessageText(read.error.messageText, "\n"));
  const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, dirname(configPath));
  return { ...parsed.options, noEmit: true, incremental: false, tsBuildInfoFile: undefined, plugins: [] };
}

/** Type errors in `file` (and in what it imports), as readable lines. `virtual` adds in-memory files. */
function typeErrors(file: string, virtual: Record<string, string> = {}): string[] {
  const options = compilerOptions();
  const host = ts.createCompilerHost(options);
  const { getSourceFile, fileExists, readFile } = host;
  host.fileExists = (f) => f in virtual || fileExists.call(host, f);
  host.readFile = (f) => virtual[f] ?? readFile.call(host, f);
  host.getSourceFile = (f, lang, onError, create) =>
    f in virtual ? ts.createSourceFile(f, virtual[f], lang) : getSourceFile.call(host, f, lang, onError, create);
  const program = ts.createProgram([file], options, host);
  return ts.getPreEmitDiagnostics(program).map((d) => {
    const where = d.file && d.start !== undefined ? d.file.getLineAndCharacterOfPosition(d.start) : null;
    const loc = d.file ? `${d.file.fileName.slice(WEB_DIR.length)}:${where ? where.line + 1 : "?"}` : "";
    return `${loc} ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`;
  });
}

describe("generated Supabase types after #247 and #258 (issue #265)", () => {
  it("the probe that reads the #247 and #258 columns type-checks against types.ts", () => {
    expect(typeErrors(PROBE)).toEqual([]);
  }, 120_000);

  it("the type check is not vacuous: a column that does not exist is a type error", () => {
    const fake = join(WEB_DIR, "tests/types/__virtual_missing_column.ts");
    const errors = typeErrors(fake, {
      [fake]: [
        'import type { Database } from "../../src/server/db/types";',
        'export type Missing = Database["public"]["Tables"]["dishes"]["Row"]["fh_no_such_column_265"];',
      ].join("\n"),
    });
    expect(errors.join("\n")).toMatch(/fh_no_such_column_265/);
  }, 120_000);
});
