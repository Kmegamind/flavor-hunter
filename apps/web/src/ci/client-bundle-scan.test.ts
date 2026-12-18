import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

// Issue 151: CI builds with fake canary keys, then scripts/scan_client_bundle.mjs fails if a DeepSeek
// (`sk-…`) or Supabase secret key pattern appears in the client bundle (.next/static). It prints file
// names only, never the matched value. Every key below is fake.
const script = path.resolve(__dirname, "../../../../scripts/scan_client_bundle.mjs");

const FAKE_DEEPSEEK = "sk-FAKEfakeCIcanary0000000000000000";
const FAKE_DEEPSEEK_HEX = "sk-" + "0123456789abcdef".repeat(2); // DeepSeek's usual shape: sk- + 32 hex
const FAKE_SUPABASE = "sb_secret_FAKEfakeCIcanary000000000";

const dirs: string[] = [];
function bundle(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(tmpdir(), "fh-bundle-"));
  dirs.push(dir);
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), body);
  }
  return dir;
}
function scan(dir: string) {
  const run = spawnSync(process.execPath, [script, dir], { encoding: "utf8" });
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
}

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("client bundle secret scan (issue 151)", () => {
  it("passes on a clean bundle", () => {
    const { status, output } = scan(bundle({ "chunks/app.js": 'const a="hello";' }));
    expect(status, output).toBe(0);
  });

  it.each([
    ["the DeepSeek canary", FAKE_DEEPSEEK],
    ["a DeepSeek-shaped key (sk- + 32 hex)", FAKE_DEEPSEEK_HEX],
    ["the Supabase secret canary", FAKE_SUPABASE],
  ])("fails on %s, naming the file but never printing the key", (_label, key) => {
    const { status, output } = scan(bundle({ "chunks/ok.js": "x", "chunks/leak.js": `var k="${key}";` }));
    expect(status).toBe(1);
    expect(output).toContain(path.join("chunks", "leak.js"));
    expect(output).not.toContain("ok.js");
    expect(output).not.toContain(key);
    expect(output).not.toContain(key.slice(3, 15));
  });

  it("does not flag a bare prefix or a word that merely ends in sk-", () => {
    const { status, output } = scan(
      bundle({
        "chunks/a.js": 'if(k.startsWith("sk-"))x();',
        "chunks/b.css": ".task-0123456789abcdef0123456789abcdef{color:red}",
      }),
    );
    expect(status, output).toBe(0);
  });

  it("fails when the folder is missing (the build did not run)", () => {
    const { status } = scan(path.join(tmpdir(), "fh-no-such-bundle"));
    expect(status).toBe(1);
  });
});
