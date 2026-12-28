// @vitest-environment jsdom
/**
 * Email sign-in switch (polish A2; docs/features/09-account-privacy.md AC-09-18, AC-09-01, AC-09-02).
 *
 * Pinned interface (see the A2 tests.md; rule changed by owner decision 2026-12-28):
 *   - `emailSignInEnabled(env?)` in ./email-sign-in.ts, pure: `env` has `NEXT_PUBLIC_EMAIL_SIGN_IN` (and may still
 *     carry `VERCEL_ENV`), both optional strings, and defaults to the process environment. Exactly `off` -> false;
 *     `on`, unset, empty or any other value -> true, in every environment, production included. `VERCEL_ENV` does
 *     not matter.
 *   - The welcome page and the email page read it at render time (server components), so a stubbed env switches them.
 *   - Off: the welcome page draws no "Continue with email" link (no hidden or disabled copy); the email page calls
 *     `redirect("/welcome")` from next/navigation (coordinator default 2026-12-28, not a not-found).
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const redirect = vi.fn((url: string) => {
  throw new Error(`NEXT_REDIRECT ${url}`);
});
const notFound = vi.fn(() => {
  throw new Error("NEXT_NOT_FOUND");
});
vi.mock("next/navigation", () => ({
  redirect: (url: string) => redirect(url),
  permanentRedirect: (url: string) => redirect(url),
  notFound: () => notFound(),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => "/welcome/email",
  useSearchParams: () => new URLSearchParams(),
}));
// The buttons and the form post to server actions; the page tests only look at what is drawn.
vi.mock("./actions", () => ({ signInWithGoogle: vi.fn(), sendEmailLink: vi.fn() }));

type Env = { NEXT_PUBLIC_EMAIL_SIGN_IN?: string; VERCEL_ENV?: string };
// Loaded lazily so the page tests below still run (and fail on behaviour) while the helper does not exist yet.
const HELPER = "./email-sign-in";
async function emailSignInEnabled(env?: Env): Promise<boolean> {
  const mod = (await import(/* @vite-ignore */ HELPER)) as { emailSignInEnabled: (env?: Env) => boolean };
  return env === undefined ? mod.emailSignInEnabled() : mod.emailSignInEnabled(env);
}

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  redirect.mockClear();
  notFound.mockClear();
});

describe("emailSignInEnabled: the switch table (AC-09-18)", () => {
  it.each([
    // [NEXT_PUBLIC_EMAIL_SIGN_IN, VERCEL_ENV, expected]
    ["on", "production", true],
    ["on", "preview", true],
    ["on", undefined, true],
    ["off", "production", false],
    ["off", "preview", false],
    ["off", undefined, false],
    [undefined, "production", true],
    [undefined, "preview", true],
    [undefined, "development", true],
    [undefined, undefined, true],
    ["", "production", true],
    ["", undefined, true],
    ["yes", "production", true],
    ["ON", "production", true],
    ["OFF", "production", true],
    [" off", "production", true],
    ["true", "production", true],
    ["true", undefined, true],
  ] as const)("NEXT_PUBLIC_EMAIL_SIGN_IN=%s, VERCEL_ENV=%s -> %s", async (flag, vercelEnv, expected) => {
    const env: Env = {};
    if (flag !== undefined) env.NEXT_PUBLIC_EMAIL_SIGN_IN = flag;
    if (vercelEnv !== undefined) env.VERCEL_ENV = vercelEnv;
    expect(await emailSignInEnabled(env)).toBe(expected);
  });

  it("reads the process environment when called without an argument", async () => {
    vi.stubEnv("NEXT_PUBLIC_EMAIL_SIGN_IN", "off");
    vi.stubEnv("VERCEL_ENV", "preview");
    expect(await emailSignInEnabled()).toBe(false);
    vi.stubEnv("NEXT_PUBLIC_EMAIL_SIGN_IN", "on");
    vi.stubEnv("VERCEL_ENV", "production");
    expect(await emailSignInEnabled()).toBe(true);
  });
});

async function renderWelcome() {
  const { default: WelcomePage } = await import("./page");
  await act(async () => {
    render(<WelcomePage params={Promise.resolve({})} searchParams={Promise.resolve({})} />);
  });
}

describe("the welcome screen follows the switch (AC-09-01, AC-09-18)", () => {
  it("off: no Continue with email link anywhere in the page, Google stays", async () => {
    vi.stubEnv("NEXT_PUBLIC_EMAIL_SIGN_IN", "off");
    await renderWelcome();
    expect(screen.getByRole("button", { name: "Continue with Google" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Continue with email" })).toBeNull();
    expect(screen.queryByText("Continue with email")).toBeNull();
    expect(document.querySelector("a[href='/welcome/email']")).toBeNull();
  });

  it("unset on the production deployment: the email link still shows (owner decision 2026-12-28)", async () => {
    vi.stubEnv("NEXT_PUBLIC_EMAIL_SIGN_IN", "");
    vi.stubEnv("VERCEL_ENV", "production");
    await renderWelcome();
    const email = screen.getByRole("link", { name: "Continue with email" });
    expect(email.getAttribute("href")).toBe("/welcome/email");
  });

  it("off on the production deployment: no email link", async () => {
    vi.stubEnv("NEXT_PUBLIC_EMAIL_SIGN_IN", "off");
    vi.stubEnv("VERCEL_ENV", "production");
    await renderWelcome();
    expect(screen.queryByRole("link", { name: "Continue with email" })).toBeNull();
    expect(document.querySelector("a[href='/welcome/email']")).toBeNull();
  });

  it("on: Continue with email links to the email screen, after Continue with Google", async () => {
    vi.stubEnv("NEXT_PUBLIC_EMAIL_SIGN_IN", "on");
    vi.stubEnv("VERCEL_ENV", "production");
    await renderWelcome();
    const email = screen.getByRole("link", { name: "Continue with email" });
    expect(email.getAttribute("href")).toBe("/welcome/email");
    const google = screen.getByRole("button", { name: "Continue with Google" });
    expect(google.compareDocumentPosition(email) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("unset outside production (local, CI): the email link shows", async () => {
    vi.stubEnv("NEXT_PUBLIC_EMAIL_SIGN_IN", "");
    vi.stubEnv("VERCEL_ENV", "");
    await renderWelcome();
    expect(screen.getByRole("link", { name: "Continue with email" })).toBeTruthy();
  });
});

describe("the email sign-in page follows the switch (AC-09-02, AC-09-18)", () => {
  it("off: a visit redirects to /welcome (coordinator default 2026-12-28), not a not-found", async () => {
    vi.stubEnv("NEXT_PUBLIC_EMAIL_SIGN_IN", "off");
    const { default: EmailSignInPage } = await import("./email/page");
    let thrown: unknown = null;
    try {
      await act(async () => {
        render(await Promise.resolve((EmailSignInPage as (props?: unknown) => ReactNode)({})));
      });
    } catch (error) {
      thrown = error;
    }
    expect(redirect).toHaveBeenCalledWith("/welcome");
    expect(notFound).not.toHaveBeenCalled();
    expect(String(thrown)).toContain("NEXT_REDIRECT /welcome");
    expect(screen.queryByRole("textbox", { name: "Email" })).toBeNull();
  });

  it("on: the page draws the email form and does not redirect", async () => {
    vi.stubEnv("NEXT_PUBLIC_EMAIL_SIGN_IN", "on");
    const { default: EmailSignInPage } = await import("./email/page");
    await act(async () => {
      render(await Promise.resolve((EmailSignInPage as (props?: unknown) => ReactNode)({})));
    });
    expect(redirect).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "Email" })).toBeTruthy();
  });

  it("unset on the production deployment: the page draws the email form and does not redirect", async () => {
    vi.stubEnv("NEXT_PUBLIC_EMAIL_SIGN_IN", "");
    vi.stubEnv("VERCEL_ENV", "production");
    const { default: EmailSignInPage } = await import("./email/page");
    await act(async () => {
      render(await Promise.resolve((EmailSignInPage as (props?: unknown) => ReactNode)({})));
    });
    expect(redirect).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "Email" })).toBeTruthy();
  });
});
