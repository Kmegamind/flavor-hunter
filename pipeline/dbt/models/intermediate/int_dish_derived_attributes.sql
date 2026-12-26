-- Derived dish attributes (AC-11-16): numbing level from the flavour grammar + ingredient lexicon, and the
-- practicality fields from the relabel (#281, AC-11-42, AC-12-17): a dish with a relabel row (the newest rubric
-- version, AC-11-50; stg_catalog__dishes carries its make_time_min, home_make_difficulty, eat_out_us and
-- rubric_version) takes those values with source `relabel` and version = the row's rubric_version; a dish without
-- one keeps NULL (source `unlabelled`).
-- Rules and column meanings: _int_attributes.yml.
{{ config(schema='intermediate', materialized='table') }}

{%- set numbing_rule_version = 'numbing-rule-1' %}

with dishes as (
    select dish_id, flavour_grammar, make_time_min, home_make_difficulty, eat_out_us, rubric_version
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
    -- Practicality (#281): the relabel row's values, never a guess (CLAUDE.md). The value, its source and its
    -- version are set together (tests/assert_derived_attributes_provenance.sql); no relabel row -> unlabelled.
    d.make_time_min::smallint as make_time_min,
    case when d.make_time_min is null then 'unlabelled' else 'relabel' end::text as make_time_min_source,
    case when d.make_time_min is not null then d.rubric_version end::text as make_time_min_version,
    d.home_make_difficulty::smallint as home_make_difficulty,
    case when d.home_make_difficulty is null then 'unlabelled' else 'relabel' end::text as home_make_difficulty_source,
    case when d.home_make_difficulty is not null then d.rubric_version end::text as home_make_difficulty_version,
    d.eat_out_us::smallint as eat_out_us,
    case when d.eat_out_us is null then 'unlabelled' else 'relabel' end::text as eat_out_us_source,
    case when d.eat_out_us is not null then d.rubric_version end::text as eat_out_us_version
from dishes d
cross join lexicon_version v
left join numbing n on n.dish_id = d.dish_id
