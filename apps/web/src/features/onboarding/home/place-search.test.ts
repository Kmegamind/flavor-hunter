import { afterEach, describe, expect, it, vi } from "vitest";

import { fetchPlaces } from "./place-search";

afterEach(() => vi.unstubAllGlobals());

function serverReturns(results: unknown) {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ results }), { status: 200 })));
}

describe("fetchPlaces", () => {
  it("keeps a place the table gives no flag (AC-06-12: the screen shows the location icon)", async () => {
    serverReturns([
      { iso2: "JP", displayName: "Japan", flag: "\u{1F1EF}\u{1F1F5}" },
      { iso2: "XT", displayName: "Testland", flag: null },
    ]);
    expect((await fetchPlaces("")).map((p) => p.iso2)).toEqual(["JP", "XT"]);
  });

  it("drops a malformed row", async () => {
    serverReturns([{ iso2: "JP", displayName: "Japan", flag: 7 }, { iso2: "MX" }]);
    expect(await fetchPlaces("")).toEqual([]);
  });
});
