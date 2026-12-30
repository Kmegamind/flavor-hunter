-- `set local jit = off` (this transaction only), as int_composition_draft: the draft_expand expression is large.
{{ config(schema='intermediate', materialized='table', pre_hook='set local jit = off') }}
-- #373 (AC-11-76, AC-11-98) [safety]: for each relabel_pending dish with an applied correction of its canonical_name
-- or variant_label (AC-11-60, raw.relabel_corrections), the draft grammar built from its delivered (uncorrected)
-- name and label with the same macro and the same other texts as int_composition_draft. Read only by the composition
-- sheet (flavor_pipeline.composition_draft.removed_by_rule): every ingredient this draft names and the current draft
-- (int_composition_draft) does not is shown as `<ingredient> (name corrected: "<delivered>" -> "<corrected>")`, so
-- the dish is a removal dish reviewed per dish (AC-11-77). It sets no status and feeds no other model. A dish whose
-- correction changes nothing (the delivered text equals the corrected one) has no row. Lives only in `intermediate`.
select
    d.dish_id,
    r.delivered_canonical_name,
    r.canonical_name,
    {{ blank_to_null('r.delivered_variant_label') }} as delivered_variant_label,
    d.variant_label,
    {{ draft_expand('d.flavour_grammar_relabel', 'r.delivered_canonical_name',
                    blank_to_null('r.delivered_variant_label'), 'd.dish_id', 'd.version_note') }}
        as flavour_grammar_delivered
from {{ ref('stg_catalog__dishes') }} as d
join {{ ref('int_composition_draft') }} as x on x.dish_id = d.dish_id
join {{ ref('stg_relabel__dishes') }} as r on r.dish_id = d.dish_id
join {{ source('raw_seed', 'relabel_corrections') }} as k on k.dish_id = d.dish_id
where d.source = 'flavor_hunter_relabel'
  and ((k.canonical_name is not null and r.delivered_canonical_name is distinct from r.canonical_name)
       or (k.variant_label is not null
           and r.delivered_variant_label is distinct from {{ blank_to_null('r.variant_label') }}))
