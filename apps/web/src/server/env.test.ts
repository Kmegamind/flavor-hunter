import { describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { EnvError, getPublicEnv, getServerEnv } from "./env";

// Fake values only. They have the right shape but are not real keys.
const FAKE_URL = "https://example-project.supabase.co";
const FAKE_PUBLISHABLE = "sb_publishable_FAKEfakeFAKEfake0000";
const FAKE_SECRET = "sb_secret_FAKEfakeFAKEfake00000000";

const fullEnv = {
  NEXT_PUBLIC_SUPABASE_URL: FAKE_URL,
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: FAKE_PUBLISHABLE,
  SUPABASE_SECRET_KEY: FAKE_SECRET,
};

function without(name: keyof typeof fullEnv) {
  const copy: Record<string, string | undefined> = { ...fullEnv };
  delete copy[name];
  return copy;
}

describe("getServerEnv", () => {
  it("returns the URL and the secret key when both are set", () => {
    expect(getServerEnv(fullEnv)).toEqual({
      supabaseUrl: FAKE_URL,
      supabaseSecretKey: FAKE_SECRET,
    });
  });

  it.each(["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SECRET_KEY"] as const)(
    "throws an EnvError naming %s when it is missing",
    (name) => {
      expect(() => getServerEnv(without(name))).toThrow(EnvError);
      expect(() => getServerEnv(without(name))).toThrow(name);
    },
  );

  it("treats an empty or whitespace-only value as missing", () => {
    expect(() =>
      getServerEnv({ ...fullEnv, SUPABASE_SECRET_KEY: "   " }),
    ).toThrow("SUPABASE_SECRET_KEY");
  });

  it("lists every missing variable in one error", () => {
    expect(() => getServerEnv({})).toThrow(
      /NEXT_PUBLIC_SUPABASE_URL.*SUPABASE_SECRET_KEY/,
    );
  });

  it("rejects a URL that is not http(s)", () => {
    expect(() =>
      getServerEnv({ ...fullEnv, NEXT_PUBLIC_SUPABASE_URL: "not a url" }),
    ).toThrow("NEXT_PUBLIC_SUPABASE_URL");
  });

  it("rejects a publishable key placed in the secret slot", () => {
    expect(() =>
      getServerEnv({ ...fullEnv, SUPABASE_SECRET_KEY: FAKE_PUBLISHABLE }),
    ).toThrow(/SUPABASE_SECRET_KEY.*publishable/);
  });

  it("never puts a key value in the error message", () => {
    let message = "";
    try {
      getServerEnv({ ...fullEnv, SUPABASE_SECRET_KEY: FAKE_PUBLISHABLE });
    } catch (error) {
      message = String(error);
    }
    expect(message).toContain("SUPABASE_SECRET_KEY");
    expect(message).not.toContain(FAKE_PUBLISHABLE);
  });
});

describe("getPublicEnv", () => {
  it("returns the URL and the publishable key, and nothing secret", () => {
    const env = getPublicEnv(fullEnv);
    expect(env).toEqual({
      supabaseUrl: FAKE_URL,
      supabasePublishableKey: FAKE_PUBLISHABLE,
    });
    expect(JSON.stringify(env)).not.toContain(FAKE_SECRET);
  });

  it("does not need the secret key", () => {
    expect(() => getPublicEnv(without("SUPABASE_SECRET_KEY"))).not.toThrow();
  });

  it("throws naming NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY when it is missing", () => {
    expect(() =>
      getPublicEnv(without("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY")),
    ).toThrow("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY");
  });

  it("rejects a secret key placed in the public slot, without echoing it", () => {
    let message = "";
    try {
      getPublicEnv({ ...fullEnv, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: FAKE_SECRET });
    } catch (error) {
      message = String(error);
    }
    expect(message).toMatch(/NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY.*secret/);
    expect(message).not.toContain(FAKE_SECRET);
  });
});
