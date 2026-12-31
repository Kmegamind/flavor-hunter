{{ config(severity='error') }}
-- AC-11-107 (a), (b), AC-11-109 (#431) [safety]: a status set by a Claude label (source `claude_label`) belongs to a
-- relabel-era dish switched to `catalog`, has its stored row (same dish, rule and label_version = derived_from), and
-- that row's input_sha256 equals the dish's current one, so a changed grammar or note voids the label. The hash is
-- written out here from the AC-11-107 Input hash formula (not the production macro): sha256 of
-- jsonb_build_object('flavour_grammar', grammar, 'hidden_ingredient_risks', coalesce(note, ''))::text, on the grammar
-- the derivation reads (stg_catalog__dishes.flavour_grammar, the draft grammar once switched).
-- Also lists an applied row whose two passes do not both give its status (AC-11-109: compatible only when both say
-- compatible, not_compatible only when both say not_compatible), or whose combined status is not its status.
-- Reads the raw label table as it is now, so a row replaced after the build fails this test until the next build.
-- Fails with one row per offending status.
select d.dish_id, d.rule, d.status::text as status, d.derived_from, 'claude label not current' as problem
from {{ ref('int_dietary_derived') }} as d
left join {{ ref('stg_catalog__dishes') }} as s on s.dish_id = d.dish_id
left join {{ source('raw_dietary', 'dietary_claude_labels') }} as l
  on l.dish_id = d.dish_id and l.rule = d.rule and l.label_version = d.derived_from
where d.source = 'claude_label'
  and (s.dish_id is null
       or s.source <> 'flavor_hunter_relabel'
       or not coalesce(s.is_draft_approved, false)
       or l.dish_id is null
       or l.input_sha256 is distinct from encode(sha256(convert_to(
              jsonb_build_object('flavour_grammar', s.flavour_grammar,
                                 'hidden_ingredient_risks', coalesce(s.hidden_ingredient_risks, ''))::text,
              'UTF8')), 'hex'))

union all

select d.dish_id, d.rule, d.status::text, d.derived_from, 'passes do not both give the applied status'
from {{ ref('int_dietary_derived') }} as d
join {{ source('raw_dietary', 'dietary_claude_labels') }} as l
  on l.dish_id = d.dish_id and l.rule = d.rule and l.label_version = d.derived_from
where d.source = 'claude_label'
  and (d.status::text not in ('compatible', 'not_compatible')
       or l.status_a <> d.status::text
       or l.status_b <> d.status::text)

union all

select d.dish_id, d.rule, d.status::text, d.derived_from, 'claude label status is not its combined status'
from {{ ref('int_dietary_derived') }} as d
join {{ ref('int_dietary_claude_labels') }} as c
  on c.dish_id = d.dish_id and c.rule = d.rule and c.label_version = d.derived_from
where d.source = 'claude_label'
  and (d.status::text is distinct from c.combined_status::text or c.combined_status::text = 'unknown')
