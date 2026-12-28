-- #355: `set local jit = off` (this transaction only): Postgres JIT-compiled the large draft_expand expression for
-- several seconds on PG15 although the query itself runs in milliseconds; results do not change.
{{ config(schema='intermediate', materialized='table', pre_hook='set local jit = off') }}
-- #264 (AC-11-55 [safety], AC-11-43): the draft composition of every relabel_pending dish, one row per dish.
-- The draft is the delivered relabel grammar (flavour_grammar_relabel) after the expansion rules of
-- raw.draft_expansion_rules and the hidden-form step (macro draft_expand, #355: item rules on the grammar items,
-- description rules on the canonical name, variant_label, `<variant>` id part and version_note, then egg, shellfish
-- and soy hidden forms in the names; a grammar nothing touches is copied unchanged). No LLM is called and nothing
-- else is added. rating_source `llm_draft` (the
-- relabel was written by LLM labellers, AC-11-47), label_version `relabel-<rubric_version>`, draft_sha256 (sha256
-- of the expanded grammar's canonical jsonb text) and is_structure_known (the dietary models' structure test plus
-- at least one `body` item, AC-11-08).
-- Lives only in `intermediate`: nothing here is published while the dish is pending. A dish whose approval
-- (raw.composition_draft_approvals) still matches its draft is switched to `catalog` in stg_catalog__dishes and
-- has no row here; a `source = catalog` dish never has a row.
-- Null rate of every column: 0 (tests/draft/assert_composition_draft_complete.sql).
with expanded as (
    select
        d.dish_id,
        d.rubric_version,
        {{ draft_expand('d.flavour_grammar_relabel', 'd.canonical_name', 'd.variant_label', 'd.dish_id',
                        'd.version_note') }} as grammar
    from {{ ref('stg_catalog__dishes') }} as d
    where d.source = 'flavor_hunter_relabel'
      and not d.is_draft_approved
)

select
    e.dish_id,
    e.grammar as flavour_grammar_draft,
    'llm_draft'::text as rating_source,
    ('relabel-' || e.rubric_version)::text as label_version,
    {{ draft_sha256('e.grammar') }} as draft_sha256,
    {{ draft_structure_known('e.grammar') }} as is_structure_known
from expanded as e
