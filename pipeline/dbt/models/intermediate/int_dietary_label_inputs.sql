{{ config(schema='intermediate', materialized='table') }}
-- #431 (AC-11-107 Scope, Inputs, Input hash [safety]): the data source of everything the Claude labeller reads, one
-- row per relabel-era dish in scope (staging source `flavor_hunter_relabel`, AC-11-49: published as
-- `relabel_pending` or switched to `catalog`) that has at least one (dish, rule) pair in scope. A pair is in scope
-- when its status is still `unknown` after the catalog label, ingredient evidence (AC-11-13) and definitions
-- (AC-11-14) in this build: for a pending dish its row of int_dietary_derived_draft; for a switched dish its row of
-- int_dietary_derived that is `unknown` or set by a Claude label (a Claude label only ever fills an `unknown`, so an
-- applied label does not take its pair out of scope and a later delivery still covers it).
-- flavour_grammar is the grammar the dietary derivation reads: flavour_grammar_draft (int_composition_draft) for a
-- pending dish, the catalog grammar for a switched one. input_sha256: macro claude_input_sha256 on that grammar and
-- the dish's hidden-ingredient note. rules_to_label: the rule ids of the pairs in scope, sorted. Allowed null rate 0
-- for dish_id, canonical_name, region, meal_role, flavour_grammar, rules_to_label (non-empty) and input_sha256
-- (_int_dietary.yml); variant_label, version_note, country_code (null only for a `shared` dish) and
-- hidden_ingredient_risks may be null. removed_by_rule is added by `python -m flavor_pipeline.label claude-inputs`
-- (the composition sheet's text, AC-11-56), not here.
-- lexicon_hit_rules (not written to inputs.json): the rules with any lexicon hit in the grammar or the note (term,
-- hidden form or may-contain, optional or not): a Claude `compatible` of such a rule never applies (AC-11-107 (d))
-- and is never a sheet candidate (AC-11-110 Candidates).
with relabel_era as (
    select
        d.dish_id,
        d.canonical_name,
        d.variant_label,
        d.version_note,
        d.country_code,
        d.region,
        d.meal_role,
        d.hidden_ingredient_risks,
        coalesce(d.is_draft_approved, false) as is_switched,
        case when d.is_draft_approved then d.flavour_grammar else x.flavour_grammar_draft end as flavour_grammar
    from {{ ref('stg_catalog__dishes') }} as d
    left join {{ ref('int_composition_draft') }} as x on x.dish_id = d.dish_id
    where d.source = 'flavor_hunter_relabel'
),

statuses as (
    select s.dish_id, s.rule, (s.status = 'unknown' or s.source = 'claude_label') as is_in_scope,
           s.has_any_lexicon_hit
    from {{ ref('int_dietary_derived') }} as s
    join relabel_era as r on r.dish_id = s.dish_id and r.is_switched
    union all
    select s.dish_id, s.rule, s.status = 'unknown' as is_in_scope, s.has_any_lexicon_hit
    from {{ ref('int_dietary_derived_draft') }} as s
    join relabel_era as r on r.dish_id = s.dish_id and not r.is_switched
),

per_dish as (
    select
        dish_id,
        array_agg(rule order by rule collate "C") filter (where is_in_scope) as rules_to_label,
        coalesce(array_agg(rule order by rule collate "C") filter (where has_any_lexicon_hit), '{}'::text[])
            as lexicon_hit_rules
    from statuses
    group by dish_id
)

select
    r.dish_id,
    r.canonical_name,
    r.variant_label,
    r.version_note,
    r.country_code,
    r.region,
    r.meal_role,
    r.flavour_grammar,
    r.hidden_ingredient_risks,
    p.rules_to_label,
    {{ claude_input_sha256('r.flavour_grammar', 'r.hidden_ingredient_risks') }} as input_sha256,
    p.lexicon_hit_rules,
    r.is_switched
from relabel_era as r
join per_dish as p on p.dish_id = r.dish_id
where r.flavour_grammar is not null
  and cardinality(p.rules_to_label) > 0
