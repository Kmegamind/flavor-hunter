{{ config(schema='intermediate', materialized='table') }}
-- #264 (AC-11-55 [safety], AC-11-43): the draft composition of every relabel_pending dish, one row per dish.
-- The draft is the delivered relabel grammar (flavour_grammar_relabel), copied unchanged: no LLM is called and
-- nothing is guessed. rating_source `llm_draft` (the relabel was written by LLM labellers, AC-11-47),
-- label_version `relabel-<rubric_version>`, draft_sha256 (sha256 of the grammar's canonical jsonb text) and
-- is_structure_known (the dietary models' structure test plus at least one `body` item, AC-11-08).
-- Lives only in `intermediate`: nothing here is published while the dish is pending. A dish whose approval
-- (raw.composition_draft_approvals) still matches its draft is switched to `catalog` in stg_catalog__dishes and
-- has no row here; a `source = catalog` dish never has a row.
-- Null rate of every column: 0 (tests/draft/assert_composition_draft_complete.sql).
select
    d.dish_id,
    d.flavour_grammar_relabel::jsonb as flavour_grammar_draft,
    'llm_draft'::text as rating_source,
    ('relabel-' || d.rubric_version)::text as label_version,
    {{ draft_sha256('d.flavour_grammar_relabel') }} as draft_sha256,
    {{ draft_structure_known('d.flavour_grammar_relabel::jsonb') }} as is_structure_known
from {{ ref('stg_catalog__dishes') }} as d
where d.source = 'flavor_hunter_relabel'
  and not d.is_draft_approved
