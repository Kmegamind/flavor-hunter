import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  callbackUrl,
  classifyCallbackError,
  classifyExchangeError,
  parseSignInMethod,
  requestOrigin,
  welcomeErrorPath,
} from "./callback";

describe("parseSignInMethod", () => {
  it.each(["google", "email"] as const)("accepts %s", (m) => expect(parseSignInMethod(m)).toBe(m));

  it.each([null, "", "github", "GOOGLE", "email "])("rejects %j", (m) =>
    expect(parseSignInMethod(m)).toBeNull(),
  );
});

describe("callbackUrl", () => {
  it("points at /auth/callback on the origin the request came from, with the method", () => {
    expect(callbackUrl("https://flavor-hunter.vercel.app", "google")).toBe(
      "https://flavor-hunter.vercel.app/auth/callback?method=google",
    );
  });

  it("works for a Vercel preview and for localhost", () => {
    expect(callbackUrl("https://flavor-hunter-git-feat-x-kmegamind.vercel.app", "email")).toBe(
      "https://flavor-hunter-git-feat-x-kmegamind.vercel.app/auth/callback?method=email",
    );
    expect(callbackUrl("http://localhost:3000", "email")).toBe(
      "http://localhost:3000/auth/callback?method=email",
    );
  });

  it("ignores a path or trailing slash on the origin", () => {
    expect(callbackUrl("http://localhost:3000/welcome/email", "email")).toBe(
      "http://localhost:3000/auth/callback?method=email",
    );
  });
});

describe("requestOrigin", () => {
  it("uses the forwarded host and protocol set by Vercel", () => {
    const h = new Headers({
      host: "internal:3000",
      "x-forwarded-host": "flavor-hunter-git-x.vercel.app",
      "x-forwarded-proto": "https",
    });
    expect(requestOrigin(h)).toBe("https://flavor-hunter-git-x.vercel.app");
  });

  it("falls back to the host header over http for localhost", () => {
    expect(requestOrigin(new Headers({ host: "localhost:3100" }))).toBe("http://localhost:3100");
  });

  it("uses https for a non-local host without a forwarded protocol", () => {
    expect(requestOrigin(new Headers({ host: "flavor-hunter.vercel.app" }))).toBe(
      "https://flavor-hunter.vercel.app",
    );
  });

  it("takes the first value of a comma-separated forwarded header", () => {
    const h = new Headers({ "x-forwarded-host": "a.vercel.app, b.example", "x-forwarded-proto": "https,http" });
    expect(requestOrigin(h)).toBe("https://a.vercel.app");
  });

  it("returns null without any host", () => {
    expect(requestOrigin(new Headers())).toBeNull();
  });

  it("returns null for a malformed host", () => {
    expect(requestOrigin(new Headers({ host: "evil.example/path?x" }))).toBeNull();
  });
});

describe("classifyCallbackError (AC-09-04)", () => {
  const q = (s: string) => new URLSearchParams(s);

  it("returns null when the provider sent no error", () => {
    expect(classifyCallbackError(q("code=abc&method=email"))).toBeNull();
  });

  it("reads an expired email link", () => {
    expect(
      classifyCallbackError(
        q("error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired"),
      ),
    ).toBe("expired");
  });

  it("reads a cancelled Google sign-in", () => {
    expect(classifyCallbackError(q("error=access_denied&error_description=user+cancelled"))).toBe("cancelled");
  });

  it("treats any other provider error as a failure", () => {
    expect(classifyCallbackError(q("error=server_error&error_description=boom"))).toBe("failed");
    expect(classifyCallbackError(q("error_code=unexpected_failure"))).toBe("failed");
  });
});

describe("classifyExchangeError", () => {
  it.each(["otp_expired", "flow_state_expired"])("treats %s as an expired link", (code) =>
    expect(classifyExchangeError({ code, message: "x" })).toBe("expired"),
  );

  it.each([
    { code: "bad_code_verifier", message: "x" },
    { code: "flow_state_not_found", message: "x" },
    { code: undefined, message: "fetch failed" },
  ])("treats %j as a failure", (err) => expect(classifyExchangeError(err)).toBe("failed"));
});

describe("welcomeErrorPath", () => {
  it("sends the user back to the welcome screen with the error kind", () => {
    expect(welcomeErrorPath("expired")).toBe("/welcome?error=expired");
    expect(welcomeErrorPath("cancelled")).toBe("/welcome?error=cancelled");
    expect(welcomeErrorPath("failed")).toBe("/welcome?error=failed");
  });
});
