/**
 * Issues #105 and #106: Start over and Delete account on the server (feature 09 AC-09-12, AC-09-14, AC-09-15).
 * The database work is in public.start_over() and public.delete_account() (tests/db/start-over.test.ts,
 * tests/db/delete-account.test.ts); these tests cover the steps around it with fakes.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { deleteAccount, type DeleteAccountDeps, DELETION_ALERT } from "./delete-account";
import { startOver, type StartOverDeps } from "./start-over";

afterEach(() => vi.restoreAllMocks());

const USER = "00000000-0000-4000-a000-0000000000c1";

function startOverDeps(over: Partial<StartOverDeps> = {}): StartOverDeps {
  return { reset: vi.fn(async () => 12), logEvent: vi.fn(async () => {}), ...over };
}

describe("startOver (AC-09-12)", () => {
  it("resets the user's data, then logs start_over_confirmed with days_since_signup", async () => {
    const deps = startOverDeps();
    expect(await startOver(deps, USER)).toEqual({ ok: true });
    expect(deps.reset).toHaveBeenCalledOnce();
    expect(deps.logEvent).toHaveBeenCalledWith(USER, "start_over_confirmed", { days_since_signup: 12 });
  });

  it("fails without logging when the reset fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const deps = startOverDeps({ reset: vi.fn(async () => Promise.reject(new Error("db down"))) });
    expect(await startOver(deps, USER)).toEqual({ ok: false, errorCode: "start_over_failed" });
    expect(deps.logEvent).not.toHaveBeenCalled();
  });

  it("a lost event never undoes a finished reset", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const deps = startOverDeps({ logEvent: vi.fn(async () => Promise.reject(new Error("insert failed"))) });
    expect(await startOver(deps, USER)).toEqual({ ok: true });
  });
});

function deleteDeps(outcomes: ("deleted" | "failed" | "not_found" | Error)[]): DeleteAccountDeps & {
  runDeletion: ReturnType<typeof vi.fn>;
  signOut: ReturnType<typeof vi.fn>;
  retryPending: ReturnType<typeof vi.fn>;
} {
  const queue = [...outcomes];
  return {
    runDeletion: vi.fn(async () => {
      const next = queue.shift() ?? "failed";
      if (next instanceof Error) throw next;
      return next;
    }),
    signOut: vi.fn(async () => {}),
    retryPending: vi.fn(async () => {}),
    wait: async () => {},
  };
}

describe("deleteAccount (AC-09-14, AC-09-15)", () => {
  it("deletes in one server operation, then signs the browser out", async () => {
    const deps = deleteDeps(["deleted"]);
    expect(await deleteAccount(deps, USER)).toEqual({ ok: true });
    expect(deps.runDeletion).toHaveBeenCalledOnce();
    expect(deps.runDeletion).toHaveBeenCalledWith(USER);
    expect(deps.signOut).toHaveBeenCalledOnce();
  });

  it("an account that is already gone counts as deleted", async () => {
    const deps = deleteDeps(["not_found"]);
    expect(await deleteAccount(deps, USER)).toEqual({ ok: true });
  });

  it("retries a partial failure on the server and alerts the owner through the log", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const deps = deleteDeps(["failed", new Error("network"), "deleted"]);
    expect(await deleteAccount(deps, USER)).toEqual({ ok: true });
    expect(deps.runDeletion).toHaveBeenCalledTimes(3);
    expect(log.mock.calls.filter((c) => String(c[0]).startsWith(DELETION_ALERT))).toHaveLength(2);
    // The log names no user: the job row in public.deletion_jobs is where the owner looks.
    expect(JSON.stringify(log.mock.calls)).not.toContain(USER);
  });

  it("still failing after the retries: tells the user it will keep trying and signs the browser out", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const deps = deleteDeps(["failed", "failed", "failed"]);
    expect(await deleteAccount(deps, USER)).toEqual({ ok: false, errorCode: "deletion_pending" });
    expect(deps.runDeletion).toHaveBeenCalledTimes(3);
    expect(deps.signOut).toHaveBeenCalledOnce();
  });

  it("a failing sign-out never turns a finished deletion into an error", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const deps = deleteDeps(["deleted"]);
    deps.signOut.mockRejectedValue(new Error("session already gone"));
    expect(await deleteAccount(deps, USER)).toEqual({ ok: true });
  });

  it("also retries other unfinished deletions, best effort", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const deps = deleteDeps(["deleted"]);
    deps.retryPending.mockRejectedValue(new Error("db down"));
    expect(await deleteAccount(deps, USER)).toEqual({ ok: true });
    expect(deps.retryPending).toHaveBeenCalledOnce();
  });
});
