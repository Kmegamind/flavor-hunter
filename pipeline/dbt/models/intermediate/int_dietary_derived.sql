{{ config(schema='intermediate', materialized='table') }}
-- Final dietary status per dish and rule (#16, #96; AC-11-13, AC-11-14, AC-11-15, AC-07-08, AC-07-09).
-- Safety stance: derivation only fills `unknown`, and only when the evidence is clear.
--   1. A catalog status other than `unknown` is kept as is (source `label`). Conflicts with ingredients or with a
--      definition are listed in int_dietary_contradictions for the owner, never corrected here.
--   2. shellfish / egg / soy: a required (not optional) grammar ingredient that matches the rule's terms or hidden
--      forms sets `not_compatible` (source `ingredients`, Q10). Ingredient evidence never sets `compatible`.
--      gluten (#327, AC-11-80, AC-11-81): a required grammar ingredient with a wheat match (the dbt seed
--      `wheat_evidence`: its term outside its exceptions) sets `not_compatible` (source `ingredients`,
--      derived_from = the wheat items only). No other gluten word gives evidence.
--   3. `compatible` implied by a definition (source `implied`, Q26): vegan compatible => dairy, egg, shellfish;
--      vegetarian compatible => shellfish; legacy fish compatible (no fish and no shellfish) => shellfish.
--      Applied only when the dish's ingredient structure is fully known and nothing in it or in its hidden-risk
--      note matches the rule's lexicon at all (term, hidden form or may-contain, optional or not).
--   4. shellfish / egg / soy still `unknown`: a gated LLM label (int_dietary_labels, source `llm_draft`,
--      derived_from = its label version, #96). `not_compatible` always; `compatible` only when nothing in the
--      grammar or risk note matches the rule's lexicon at all. Never where a rule whose definition covers this one
--      (the implications below) is `omit_on_request` or `compatible`: the definition decides there, and an LLM
--      `not_compatible` would contradict it (prerequisite gate, AC-11-09).
--   5. Everything else stays `unknown` (hidden from users with that rule).
-- The fish rule keeps the legacy fish status, which covered fish and shellfish (Q11): nothing here changes it.
-- #264 (AC-11-55): the steps are the macro dietary_derived (macros/composition.sql), shared with the draft model
-- int_dietary_derived_draft.
{{ dietary_derived(ref('stg_catalog__dietary'), ref('stg_catalog__dishes'), ref('int_dietary_ingredient_hits'),
                   ref('int_dietary_labels')) }}
