{{ config(schema='intermediate', materialized='table') }}
-- Which dietary rules each dish's ingredients (and hidden-ingredient-risk note) match in the ingredient lexicon.
-- One row per text and rule that matches. Implements the lexicon's `matching` field
-- (data/seed/ingredient_lexicon.json) in SQL; pipeline/tests/test_dietary_derived.py checks it against the Python
-- matcher (flavor_pipeline.lexicon) on the whole catalog.
--   1. text normalised like the terms (macro lexicon_norm); terms are stored normalised
--   2. a term matches whole words: every run of n consecutive words is compared with the n-word terms, the last
--      word may carry a plural ending ('s' / 'es'; consonant+'y' terms: 'ies' instead)
--   3. a term occurrence lying inside an occurrence of one of the same rule's exceptions does not count
--   4. `definite` = a term or hidden form matched; otherwise `may_contain`
-- Word n-grams joined on equality (instead of one regex per term) keep this fast and make rule 3 exact (spans).
-- #264 (AC-11-55): the query is the macro dietary_ingredient_hits (macros/composition.sql), shared with the draft
-- model int_dietary_derived_draft.
{{ dietary_ingredient_hits(ref('stg_catalog__dishes')) }}
