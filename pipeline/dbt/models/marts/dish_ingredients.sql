-- One row per flavour-grammar ingredient: the table the app loads as `dish_ingredients` (recipes, skip terms,
-- "Skip the {ingredient}." notes). Tiers: base (sauce, broth), body (main components), accent (garnish, finish).
-- Only an explicit `"optional": true` makes an ingredient optional, as in the dietary models (#16): anything else
-- counts as required. tests/marts/assert_dish_ingredients_cover_grammar.sql checks that no item is dropped.
-- (Starts with a CTE: dbt's unit tests inject their fixtures at the first `with`, which must not be the one in
-- `with ordinality`.)
-- #264 (AC-11-55): the derivation is the macro grammar_ingredient_rows (macros/composition.sql), shared with the
-- draft model int_dish_ingredients_draft.
with dishes as (
    select dish_id, flavour_grammar from {{ ref('stg_catalog__dishes') }}
)

{{ grammar_ingredient_rows('dishes') }}
