import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

// Issue 113: scripts/smoke/prod_smoke.mjs sends signed-out GET requests to a deployed URL. These tests run it
// against a local stub server that answers like a healthy (or broken) production deployment.
const script = path.resolve(__dirname, "../../../../scripts/smoke/prod_smoke.mjs");
const SUPABASE = "https://example-ref.supabase.co";

type Reply = { status: number; headers?: Record<string, string>; body?: string };
type Routes = Record<string, Reply>;

const healthy = (): Routes => ({
  "/api/health": {
    status: 200,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
    body: JSON.stringify({ status: "ok", supabaseUrl: SUPABASE }),
  },
  "/welcome": { status: 200, body: "<button>Continue with Google</button><a>Continue with email</a>" },
  "/today": { status: 307, headers: { location: "/welcome" } },
  "/privacy": { status: 200, body: "Privacy" },
  "/dev/ui": { status: 404, body: "not found" },
});

const servers: Server[] = [];
async function serve(routes: Routes): Promise<string> {
  const server = createServer((req, res) => {
    const reply = routes[new URL(req.url ?? "/", "http://x").pathname] ?? { status: 404 };
    res.writeHead(reply.status, reply.headers);
    res.end(reply.body ?? "");
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function run(...args: string[]): Promise<{ status: number | null; output: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script, ...args]);
    let output = "";
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", (d) => (output += d));
    child.on("close", (status) => resolve({ status, output }));
  });
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
});

describe("production smoke script (issue 113)", () => {
  it("passes on a healthy deployment and prints the public Supabase URL", async () => {
    const { status, output } = await run(await serve(healthy()), "--expect-supabase", SUPABASE);
    expect(status, output).toBe(0);
    expect(output).toContain("All 5 checks passed.");
    expect(output).toContain(SUPABASE);
  });

  it("fails when the deployment points at a different Supabase project", async () => {
    const { status, output } = await run(await serve(healthy()), "--expect-supabase", "https://other.supabase.co");
    expect(status).toBe(1);
    expect(output).toMatch(/FAIL {2}GET \/api\/health/);
  });

  it("fails when the Supabase URL is not set", async () => {
    const routes = healthy();
    routes["/api/health"].body = JSON.stringify({ status: "ok", supabaseUrl: null });
    const { status, output } = await run(await serve(routes));
    expect(status).toBe(1);
    expect(output).toContain("NEXT_PUBLIC_SUPABASE_URL");
  });

  it("fails when an app screen is open without sign-in, or the dev pages show", async () => {
    const routes = healthy();
    routes["/today"] = { status: 200, body: "Today" };
    routes["/dev/ui"] = { status: 200, body: "UI kit" };
    const { status, output } = await run(await serve(routes));
    expect(status).toBe(1);
    expect(output).toContain("2 of 5 checks failed.");
  });

  it("refuses a plain-http URL that is not localhost", async () => {
    const { status, output } = await run("http://flavor-hunter.example");
    expect(status).toBe(1);
    expect(output).toContain("must be https");
  });
});
