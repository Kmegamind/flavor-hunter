{{ config(schema='intermediate', materialized='table') }}
-- Final dietary status per dish and rule before LLM labelling (#16; AC-11-13, AC-11-14, AC-07-08, AC-07-09).
-- Safety stance: derivation only fills `unknown`, and only when the evidence is clear.
--   1. A catalog status other than `unknown` is kept as is (source `label`). Conflicts with ingredients or with a
--      definition are listed in int_dietary_contradictions for the owner, never corrected here.
--   2. shellfish / egg / soy: a required (not optional) grammar ingredient that matches the rule's terms or hidden
--      forms sets `not_compatible` (source `ingredients`, Q10). Ingredient evidence never sets `compatible`.
--   3. `compatible` implied by a definition (source `implied`, Q26): vegan compatible => dairy, egg, shellfish;
--      vegetarian compatible => shellfish; legacy fish compatible (no fish and no shellfish) => shellfish.
--      Applied only when the dish's ingredient structure is fully known and nothing in it or in its hidden-risk
--      note matches the rule's lexicon at all (term, hidden form or may-contain, optional or not).
--   4. Everything else stays `unknown` (hidden from users with that rule).
-- The fish rule keeps the legacy fish status, which covered fish and shellfish (Q11): nothing here changes it.
with labels as (
    select dish_id, rule, status, source_column, left(source_column, -7) as rule_key
    from {{ ref('stg_catalog__dietary') }}
),

structure as (
    -- known = the grammar is an object of arrays, lists at least one item, and every item names an ingredient
    select
        d.dish_id,
        coalesce(
            jsonb_typeof(d.flavour_grammar) = 'object'
            and not exists (
                select 1 from jsonb_each(d.flavour_grammar) as p where jsonb_typeof(p.value) <> 'array')
            and exists (
                select 1
                from jsonb_each(d.flavour_grammar) as p
                cross join lateral jsonb_array_elements(
                    case when jsonb_typeof(p.value) = 'array' then p.value else '[]'::jsonb end) as e (item))
            and not exists (
                select 1
                from jsonb_each(d.flavour_grammar) as p
                cross join lateral jsonb_array_elements(
                    case when jsonb_typeof(p.value) = 'array' then p.value else '[]'::jsonb end) as e (item)
                where jsonb_typeof(e.item -> 'ingredient') is distinct from 'string'
                   or {{ lexicon_norm("e.item ->> 'ingredient'") }} = ''),
            false) as is_structure_known
    from {{ ref('stg_catalog__dishes') }} as d
),

evidence as (
    select
        dish_id,
        rule_key,
        string_agg(distinct ingredient, '; ' order by ingredient)
            filter (where origin = 'grammar' and match_class = 'definite' and not is_optional) as required_hits,
        true as any_hit
    from {{ ref('int_dietary_ingredient_hits') }}
    group by dish_id, rule_key
),

implications (rule, source_rule) as (
    values ('dairy_free', 'vegan'), ('egg_free', 'vegan'), ('shellfish_free', 'vegan'),
           ('shellfish_free', 'vegetarian'), ('shellfish_free', 'fish_free')
),

implied as (
    select l.dish_id, i.rule, string_agg(i.source_rule, ', ' order by i.source_rule) as implied_from
    from implications as i
    join labels as l on l.rule = i.source_rule and l.status = 'compatible'
    group by l.dish_id, i.rule
),

decided as (
    select
        l.dish_id,
        l.rule,
        l.status as labelled_status,
        l.source_column,
        e.required_hits,
        coalesce(e.any_hit, false) as any_hit,
        coalesce(s.is_structure_known, false) as is_structure_known,
        im.implied_from,
        case
            when l.status <> 'unknown' then 'label'
            when l.rule in ('shellfish_free', 'egg_free', 'soy_free') and e.required_hits is not null
                then 'ingredients'
            when im.implied_from is not null and s.is_structure_known and e.any_hit is null then 'implied'
            else 'label'
        end as source
    from labels as l
    left join evidence as e on e.dish_id = l.dish_id and e.rule_key = l.rule_key
    left join structure as s on s.dish_id = l.dish_id
    left join implied as im on im.dish_id = l.dish_id and im.rule = l.rule
)

select
    dish_id,
    rule,
    case source
        when 'ingredients' then 'not_compatible'::public.dietary_status
        when 'implied' then 'compatible'::public.dietary_status
        else labelled_status
    end as status,
    source,
    case source
        when 'ingredients' then required_hits
        when 'implied' then implied_from
        else source_column
    end as derived_from,
    labelled_status,
    implied_from,
    (implied_from is not null and labelled_status = 'unknown' and source <> 'implied') as is_implied_blocked,
    is_structure_known,
    required_hits,
    any_hit as has_any_lexicon_hit
from decided
