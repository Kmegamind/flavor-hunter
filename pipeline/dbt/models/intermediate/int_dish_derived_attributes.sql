-- Derived dish attributes (AC-11-16): numbing level from the flavour grammar + ingredient lexicon, and the
-- practicality fields, which stay NULL (source `unlabelled`) until a labelling run fills them.
-- Rules and column meanings: _int_attributes.yml.
{{ config(schema='intermediate', materialized='table') }}

{%- set numbing_rule_version = 'numbing-rule-1' %}

with dishes as (
    select dish_id, flavour_grammar
    from {{ ref('stg_catalog__dishes') }}
),

-- Numbing terms with the lexicon's whole-word pattern (matching rule 2 in data/seed/ingredient_lexicon.json,
-- same as flavor_pipeline.lexicon._pattern): optional plural 's'/'es'; consonant + 'y' also matches 'ies'.
-- Terms are already normalised ([a-z0-9] words separated by single spaces), so they need no escaping.
numbing_terms as (
    select
        term,
        lexicon_version,
        '(?<!\w)'
            || case when term ~ '[^aeiou]y$' then left(term, -1) || '(?:y|ies)' else term || '(?:s|es)?' end
            || '(?!\w)' as pattern
    from {{ source('lexicon', 'ingredient_lexicon') }}
    where kind = 'numbing_term'
),

lexicon_version as (
    select coalesce(max(lexicon_version), 'none') as lexicon_version from numbing_terms
),

-- One row per grammar ingredient, with the text normalised like flavor_pipeline.normalize.norm.
ingredients as (
    select
        d.dish_id,
        t.tier,
        i.ordinality as position,
        i.item ->> 'ingredient' as ingredient,
        (i.item ->> 'prominence')::float8 as prominence,
        coalesce((i.item ->> 'optional')::boolean, false) as is_optional,
        trim(regexp_replace(replace(replace(regexp_replace(lower(regexp_replace(normalize(
            translate(
                replace(replace(replace(replace(replace(replace(replace(
                    i.item ->> 'ingredient',
                    'ß', 'ss'), 'æ', 'ae'), 'Æ', 'ae'), 'œ', 'oe'), 'þ', 'th'), '’', ''''), '‘', ''''),
                'đĐıøØłŁ', 'ddiooll'),
            NFKD),
            '[̀-ͯ᪰-᫿᷀-᷿⃐-⃿︠-︯]', '', 'g')),
            '&', ' and ', 'g'), '''', ''), '_', ' '),
            '[^[:alnum:]]+', ' ', 'g')) as ingredient_norm
    from dishes d
    cross join lateral (values ('base'), ('body'), ('accent')) as t(tier)
    cross join lateral jsonb_array_elements(coalesce(d.flavour_grammar -> t.tier, '[]'::jsonb))
        with ordinality as i(item, ordinality)
),

numbing_hits as (
    select
        i.dish_id,
        i.tier,
        i.position,
        i.ingredient,
        i.is_optional,
        case
            when i.is_optional then 1
            when i.tier = 'body' or i.prominence >= 0.5 then 2
            else 1
        end as level
    from ingredients i
    where exists (select 1 from numbing_terms n where i.ingredient_norm ~ n.pattern)
),

numbing as (
    select
        dish_id,
        max(level) as numbing_level,
        bool_and(is_optional) as numbing_is_optional,
        array_agg(ingredient order by
            case tier when 'base' then 1 when 'body' then 2 else 3 end, position) as numbing_ingredients
    from numbing_hits
    group by dish_id
)

select
    d.dish_id,
    coalesce(n.numbing_level, 0)::smallint as numbing_level,
    coalesce(n.numbing_is_optional, false) as numbing_is_optional,
    coalesce(n.numbing_ingredients, '{}'::text[]) as numbing_ingredients,
    'ingredient_lexicon'::text as numbing_level_source,
    '{{ numbing_rule_version }}/lexicon-' || v.lexicon_version as numbing_level_version,
    -- Practicality: not labelled yet. Never filled with a guess (CLAUDE.md); a labelling run sets the value,
    -- its source and its version together (tests/assert_derived_attributes_provenance.sql).
    null::smallint as make_time_min,
    'unlabelled'::text as make_time_min_source,
    null::text as make_time_min_version,
    null::smallint as home_make_difficulty,
    'unlabelled'::text as home_make_difficulty_source,
    null::text as home_make_difficulty_version,
    null::smallint as eat_out_us,
    'unlabelled'::text as eat_out_us_source,
    null::text as eat_out_us_version
from dishes d
cross join lexicon_version v
left join numbing n on n.dish_id = d.dish_id
