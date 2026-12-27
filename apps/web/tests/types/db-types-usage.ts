/**
 * Issue #265: a compile-time probe of the generated Supabase types (src/server/db/types.ts).
 *
 * It compiles only when types.ts was regenerated from a local stack that has the #247 answer-scale migration
 * (AC-12-02, AC-11-48: version_id, answer, chip, reasons and the three new tables) and the #258 relabel migration
 * (AC-11-44, AC-11-45, AC-11-42: is_common_version, rubric_version, version_note and the layer-3 columns on
 * public.dishes). It is type-checked by src/server/db/types.test.ts (Vitest, through the TypeScript compiler API)
 * and by every full type check of the app (`npm run build`). Nothing here runs.
 */
import type { Database } from "../../src/server/db/types";
import type { CatalogVersionRow } from "../../src/server/legacy/legacy-answers";

type Tables = Database["public"]["Tables"];
type Row<N extends keyof Tables> = Tables[N]["Row"];
type Insert<N extends keyof Tables> = Tables[N]["Insert"];

type Equal<A, B> = (<G>() => G extends A ? 1 : 2) extends <G>() => G extends B ? 1 : 2 ? true : false;
type Expect<T extends true> = T;

/** The legacy reader's catalog row (AC-11-44) is read straight from a generated dishes row. */
export const catalogVersionRow = (r: Row<"dishes">): CatalogVersionRow => ({
  dish_id: r.dish_id,
  concept_id: r.concept_id,
  is_common_version: r.is_common_version,
});

export type GeneratedTypeChecks = [
  // #258 on public.dishes (AC-11-44, AC-11-45, AC-11-42, AC-11-43)
  Expect<Equal<Row<"dishes">["is_common_version"], boolean>>,
  Expect<Equal<Row<"dishes">["rubric_version"], string | null>>,
  Expect<Equal<Row<"dishes">["version_note"], string | null>>,
  Expect<Equal<Row<"dishes">["sweet_v1"], number | null>>,
  Expect<Equal<Row<"dishes">["pattern"], string | null>>,
  Expect<Equal<Row<"dishes">["carrier"], string | null>>,
  Expect<Equal<Row<"dishes">["numbing"], number | null>>,
  Expect<null extends Row<"dishes">["flavour_sources"] ? true : false>,
  Expect<null extends Row<"dishes">["flavour_grammar_relabel"] ? true : false>,
  // #247 on the answer tables (AC-12-02, AC-11-48, AC-03-34, AC-04-16)
  Expect<Equal<Row<"swipe_actions">["version_id"], string | null>>,
  Expect<Equal<Row<"swipe_actions">["reasons"], string[]>>,
  Expect<Equal<Row<"feedback">["version_id"], string | null>>,
  Expect<Equal<Row<"feedback">["answer"], string | null>>,
  // old rows keep rating, new rows carry answer: rating became nullable
  Expect<Equal<Row<"feedback">["rating"], string | null>>,
  Expect<Equal<Row<"user_signals">["version_id"], string | null>>,
  Expect<Equal<Row<"user_signals">["chip"], string | null>>,
  // the insert trigger fills a missing version_id, so inserts may leave it out
  Expect<undefined extends Insert<"swipe_actions">["version_id"] ? true : false>,
  Expect<undefined extends Insert<"feedback">["version_id"] ? true : false>,
  Expect<undefined extends Insert<"user_signals">["version_id"] ? true : false>,
  // the #247 tables (AC-05-17, AC-05-30, AC-12-20, AC-08-26)
  Expect<Equal<Row<"user_dish_lists">["version_id"], string>>,
  Expect<Equal<Row<"user_dish_lists">["crave"], boolean>>,
  // #311: why a removed list row was taken off (AC-11-58); null on live rows
  Expect<Equal<Row<"user_dish_lists">["removal_reason"], string | null>>,
  Expect<Equal<Row<"user_hidden_tags">["tag_id"], string>>,
  Expect<Equal<Row<"my_versions">["version_id"], string>>,
];
