/**
 * AC-08-28: the app only inserts and reads `ai_calls` rows; no app code updates, upserts or deletes them (the
 * database now refuses those for a signed-in user, and account deletion removes the rows through `delete_account`).
 * Static check over every non-test source file under src/: each `.from("ai_calls")` query chain may call `.insert(`
 * and `.select(` but never `.update(`, `.upsert(` or `.delete(`.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../../", import.meta.url));

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

/** Each `.from("ai_calls")` (any quote style) with the rest of its statement, up to the next `;`. */
function aiCallsChains(text: string): string[] {
  const out: string[] = [];
  const re = /\.from\(\s*(["'`])ai_calls\1\s*\)/g;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const end = text.indexOf(";", m.index);
    out.push(text.slice(m.index, end === -1 ? undefined : end));
  }
  return out;
}

const WRITE = /\.(update|upsert|delete)\s*\(/;

describe("no app code updates, upserts or deletes ai_calls rows (AC-08-28)", () => {
  const files = sourceFiles(SRC);
  const chains = files.flatMap((f) =>
    aiCallsChains(readFileSync(f, "utf8")).map((chain) => ({ file: relative(SRC, f), chain })),
  );

  it("finds the call log's insert and the rate-limit read (the scan works)", () => {
    expect(chains.some((c) => /\.insert\s*\(/.test(c.chain))).toBe(true);
    expect(chains.some((c) => /\.select\s*\(/.test(c.chain))).toBe(true);
  });

  it("no ai_calls query chain calls .update(, .upsert( or .delete(", () => {
    expect(chains.filter((c) => WRITE.test(c.chain)).map((c) => `${c.file}: ${c.chain.slice(0, 120)}`)).toEqual([]);
  });

  it("the scan catches an update, an upsert and a delete", () => {
    const sample = [
      `await client.from("ai_calls").update({ kind: "lookup" }).eq("id", 1);`,
      `await client\n  .from('ai_calls')\n  .upsert(row);`,
      "await client.from(`ai_calls`).delete().eq('user_id', id);",
      `await client.from("ai_calls").insert(row);`,
    ].join("\n");
    expect(aiCallsChains(sample).map((c) => WRITE.test(c))).toEqual([true, true, true, false]);
  });
});
