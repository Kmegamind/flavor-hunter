// @vitest-environment jsdom
/**
 * Issue #288, round 2: the Home screen's load error (docs/features/05-my-taste.md AC-05-38, rewritten 2026-12-27;
 * DESIGN 6.9a States, 5.12). Given the load fails, the screen shows "Couldn't load your homes." with a Try again action
 * that repeats the load (the page renders again on the server: router.refresh()).
 *
 * Interface: `HomeLoadError` from ./home-screen (no props).
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, push: vi.fn(), back: vi.fn() }) }));

import { HomeLoadError } from "./home-screen";

afterEach(() => {
  cleanup();
  refresh.mockReset();
});

describe("Home screen load error (AC-05-38)", () => {
  it("shows \"Couldn't load your homes.\" with Try again, which repeats the load", () => {
    render(<HomeLoadError />);
    expect(screen.getByText("Couldn't load your homes.")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1, name: "Home" })).toBeTruthy();
    expect(screen.getByRole("link", { name: /My Taste|Back/ }).getAttribute("href")).toBe("/my-taste");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
