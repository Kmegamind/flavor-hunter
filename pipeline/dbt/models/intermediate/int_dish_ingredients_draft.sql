{{ config(schema='intermediate', materialized='table') }}
-- #264 (AC-11-55 [safety]): the draft ingredient rows of the relabel_pending dishes, the same columns and the same
-- derivation as the dish_ingredients mart (the shared macro grammar_ingredient_rows), built from
-- int_composition_draft.flavour_grammar_draft. Intermediate only: never published.
with dishes as (
    select dish_id, flavour_grammar_draft as flavour_grammar from {{ ref('int_composition_draft') }}
)

{{ grammar_ingredient_rows('dishes') }}
