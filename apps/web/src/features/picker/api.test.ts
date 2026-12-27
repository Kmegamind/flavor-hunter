/**
 * Issue #282, review finding F3 (review-correctness.md #3; docs/features/12-taste-model.md AC-12-32): the browser client
 * of the shared picker names the picked ingredient row by its ingredient, not only by its first term, so two rows that
 * share a first term ("Lamb liver": lamb + offal; "Lamb shoulder": lamb) stay apart on the server.
 *
 * Interface expected (test writer's proposal, round 4; a rename goes through a TCR):
 *   `pickerApi.pickIngredient(versionId, term, ingredient)` posts `{ versionId, term, ingredient }` to
 *   /api/picker/ingredient.
 * Synthetic data only.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { pickerApi } from "./api";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("[F3] pickerApi.pickIngredient sends the tapped row (AC-12-32)", () => {
  it("posts the version, the row's first term and the row's ingredient", async () => {
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ result: { term: "lamb", terms: ["lamb"] } }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const pick = pickerApi.pickIngredient as (versionId: string, term: string, ingredient: string) => Promise<{ term: string }>;
    await pick("kebab/common", "lamb", "Lamb shoulder");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/picker/ingredient");
    expect(JSON.parse(String(init.body))).toEqual({ versionId: "kebab/common", term: "lamb", ingredient: "Lamb shoulder" });
  });
});
