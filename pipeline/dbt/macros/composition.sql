{#- #264 (AC-11-55 [safety]): each composition and dietary derivation exists once, as a macro used by both the
    catalog model and its draft model (no rule is copied). Each macro takes the relations (or CTE names) it reads:
    `dishes` has dish_id, flavour_grammar (jsonb) and, for the dietary macros, hidden_ingredient_risks.
    Catalog: dish_ingredients, int_dietary_ingredient_hits, int_dietary_derived (on stg_catalog__dishes).
    Draft: int_dish_ingredients_draft, int_dietary_derived_draft (on int_composition_draft). -#}

{#- sha256 of a grammar's canonical jsonb text (Postgres jsonb::text), hex: the draft_sha256 of AC-11-55 and the
    value an approval must still match before a dish switches (AC-11-56). -#}
{% macro draft_sha256(expr) -%}
encode(sha256(convert_to(({{ expr }})::jsonb::text, 'UTF8')), 'hex')
{%- endmacro %}

{#- AC-11-55 (rewritten 2026-12-27, owner decision): the draft grammar of a relabel grammar `expr` (jsonb). An item
    whose ingredient matches a trigger of raw.draft_expansion_rules (the lexicon matching of AC-11-51: whole words,
    the last word optionally plural; a trigger ending in consonant + y also as -ies) gets each `adds` ingredient that
    its tier does not already name (lexicon-normalised text equal) appended to that tier as a new item
    `{"ingredient": ..., "drives": []}` (not optional; no prominence: nothing is guessed), in the order of the first
    matching item, then trigger, then the rule's order. The original item is kept. A grammar no trigger touches is
    returned unchanged, so its draft_sha256 does not change. Used by int_composition_draft and, for the switch, by
    stg_catalog__dishes: one rule, one macro. -#}
{% macro draft_expand(expr) -%}
(
    with src as (
        select ({{ expr }})::jsonb as g
    ),

    items as (
        select p.key as tier, e.pos, ' ' || {{ lexicon_norm("e.item ->> 'ingredient'") }} || ' ' as txt
        from src
        cross join lateral jsonb_each(case when jsonb_typeof(src.g) = 'object' then src.g else '{}'::jsonb end)
            as p
        cross join lateral jsonb_array_elements(
            case when jsonb_typeof(p.value) = 'array' then p.value else '[]'::jsonb end)
            with ordinality as e (item, pos)
        where jsonb_typeof(e.item -> 'ingredient') = 'string'
    ),

    rules as (
        select r.trigger, {{ lexicon_norm('r.trigger') }} as t, r.adds
        from {{ source('raw_seed', 'draft_expansion_rules') }} as r
    ),

    added as (
        select i.tier, a.ingredient, min(i.pos) as pos, min(r.trigger) as trigger, min(a.n) as n
        from items as i
        join rules as r
          on r.t <> ''
         and case when r.t ~ '[^aeiou]y$'
                  then i.txt like '% ' || r.t || ' %' or i.txt like '% ' || left(r.t, -1) || 'ies %'
                  else i.txt like '% ' || r.t || ' %' or i.txt like '% ' || r.t || 's %'
                       or i.txt like '% ' || r.t || 'es %' end
        cross join lateral unnest(r.adds) with ordinality as a (ingredient, n)
        where not exists (
            select 1 from items as x
            where x.tier = i.tier and x.txt = ' ' || {{ lexicon_norm('a.ingredient') }} || ' ')
        group by i.tier, a.ingredient
    )

    select case
        when not exists (select 1 from added) then (select g from src)
        else (
            select jsonb_object_agg(
                p.key,
                case when jsonb_typeof(p.value) = 'array'
                     then p.value || coalesce(
                         (select jsonb_agg(jsonb_build_object('ingredient', ad.ingredient, 'drives', '[]'::jsonb)
                                           order by ad.pos, ad.trigger, ad.n)
                          from added as ad where ad.tier = p.key),
                         '[]'::jsonb)
                     else p.value end)
            from src cross join lateral jsonb_each(src.g) as p)
    end
)
{%- endmacro %}

{#- The dietary models' structure test: the grammar is an object of arrays, lists at least one item, and every item
    names an ingredient. Never null. -#}
{% macro grammar_structure_known(expr) -%}
coalesce(
    jsonb_typeof({{ expr }}) = 'object'
    and not exists (
        select 1 from jsonb_each({{ expr }}) as p where jsonb_typeof(p.value) <> 'array')
    and exists (
        select 1
        from jsonb_each({{ expr }}) as p
        cross join lateral jsonb_array_elements(
            case when jsonb_typeof(p.value) = 'array' then p.value else '[]'::jsonb end) as e (item))
    and not exists (
        select 1
        from jsonb_each({{ expr }}) as p
        cross join lateral jsonb_array_elements(
            case when jsonb_typeof(p.value) = 'array' then p.value else '[]'::jsonb end) as e (item)
        where jsonb_typeof(e.item -> 'ingredient') is distinct from 'string'
           or {{ lexicon_norm("e.item ->> 'ingredient'") }} = ''),
    false)
{%- endmacro %}

{#- AC-11-55: is_structure_known of a draft = the structure test above plus at least one `body` item (AC-11-08).
    A pending dish without it never switches (AC-11-56). -#}
{% macro draft_structure_known(expr) -%}
coalesce(
    {{ grammar_structure_known(expr) }}
    and jsonb_typeof(({{ expr }}) -> 'body') = 'array'
    and jsonb_array_length(({{ expr }}) -> 'body') > 0,
    false)
{%- endmacro %}

{#- One row per flavour-grammar ingredient (the dish_ingredients contract). Tiers base, body, accent; positions from
    1; only an explicit `"optional": true` is optional. -#}
{% macro grammar_ingredient_rows(dishes) -%}
select
    d.dish_id,
    t.tier,
    i.position,
    i.item ->> 'ingredient' as ingredient,
    {{ lexicon_norm("i.item ->> 'ingredient'") }} as ingredient_norm,
    case when jsonb_typeof(i.item -> 'prominence') = 'number' then (i.item ->> 'prominence')::float8 end
        as prominence,
    array(
        select v.dim
        from jsonb_array_elements_text(
            case when jsonb_typeof(i.item -> 'drives') = 'array' then i.item -> 'drives' else '[]'::jsonb end)
            with ordinality as v (dim, n)
        order by v.n) as drives,
    coalesce(i.item -> 'optional' = 'true'::jsonb, false) as is_optional
from {{ dishes }} as d
cross join lateral (values ('base'), ('body'), ('accent')) as t (tier)
cross join lateral jsonb_array_elements(
    case when jsonb_typeof(d.flavour_grammar -> t.tier) = 'array' then d.flavour_grammar -> t.tier
         else '[]'::jsonb end)
    with ordinality as i (item, position)
{%- endmacro %}

{#- Which dietary rules each dish's ingredients (and hidden-ingredient-risk note) match in the ingredient lexicon:
    the query of int_dietary_ingredient_hits (rules documented there). A complete query with its own `with`. -#}
{% macro dietary_ingredient_hits(dishes) -%}
with grammar_items as (
    select
        d.dish_id,
        p.key as grammar_part,
        e.position,
        e.item ->> 'ingredient' as ingredient,
        -- only an explicit `"optional": true` counts as optional; anything else is treated as required
        coalesce(e.item -> 'optional' = 'true'::jsonb, false) as is_optional
    from {{ dishes }} as d
    cross join lateral jsonb_each(
        case when jsonb_typeof(d.flavour_grammar) = 'object' then d.flavour_grammar else '{}'::jsonb end) as p
    cross join lateral jsonb_array_elements(
        case when jsonb_typeof(p.value) = 'array' then p.value else '[]'::jsonb end)
        with ordinality as e (item, position)
    where jsonb_typeof(e.item -> 'ingredient') = 'string'
),

texts as (
    select row_number() over () as text_id, *
    from (
        select dish_id, 'grammar' as origin, grammar_part, position, ingredient, is_optional
        from grammar_items
        union all
        select dish_id, 'risks', null, null, hidden_ingredient_risks, false
        from {{ dishes }}
        where coalesce(trim(hidden_ingredient_risks), '') <> ''
    ) as t
),

words as (
    select t.text_id, string_to_array({{ lexicon_norm('t.ingredient') }}, ' ') as w
    from texts as t
),

lexicon as (
    select kind, key as rule_key, term,
           term ~ '[^aeiou]y$' as is_y_plural,
           array_length(string_to_array(term, ' '), 1) as n_words
    from {{ source('raw', 'ingredient_lexicon') }}
    where kind in ('term', 'hidden_form', 'may_contain', 'exception')
),

-- every run of n consecutive words (1 <= n <= longest term), as [first, last] word positions
ngrams as (
    select w.text_id, s.first_word, s.first_word + n.n - 1 as last_word,
           array_to_string(w.w[s.first_word:s.first_word + n.n - 2], ' ') as head,  -- words before the last
           w.w[s.first_word + n.n - 1] as last
    from words as w
    cross join generate_series(1, (select max(n_words) from lexicon)) as n (n)
    cross join lateral generate_series(1, coalesce(array_length(w.w, 1), 0) - n.n + 1) as s (first_word)
    where w.w[1] <> ''
),

-- what the run would be without a plural ending on its last word
forms as (
    select text_id, first_word, last_word, head, last as base, '' as ending from ngrams
    union all
    select text_id, first_word, last_word, head, left(last, -1), 's' from ngrams
    where last like '_%s'
    union all
    select text_id, first_word, last_word, head, left(last, -2), 'es' from ngrams
    where last like '_%es'
    union all
    select text_id, first_word, last_word, head, left(last, -3) || 'y', 'ies' from ngrams
    where last like '_%ies'
),

occurrences as (
    select distinct f.text_id, f.first_word, f.last_word, l.kind, l.rule_key, l.term
    from forms as f
    join lexicon as l
      on l.term = case when f.head = '' then f.base else f.head || ' ' || f.base end
     and (f.ending = ''
          or (l.is_y_plural and f.ending = 'ies')
          or (not l.is_y_plural and f.ending in ('s', 'es')))
),

hits as (
    select o.*
    from occurrences as o
    where o.kind in ('term', 'hidden_form', 'may_contain')
      and not exists (
          select 1 from occurrences as x
          where x.kind = 'exception' and x.text_id = o.text_id and x.rule_key = o.rule_key
            and x.first_word <= o.first_word and o.last_word <= x.last_word)
)

select
    t.dish_id,
    t.origin,
    t.grammar_part,
    t.position,
    t.ingredient,
    t.is_optional,
    h.rule_key,
    case when bool_or(h.kind in ('term', 'hidden_form')) then 'definite' else 'may_contain' end as match_class,
    array_agg(distinct h.term order by h.term) as matched_terms
from hits as h
join texts as t using (text_id)
group by t.text_id, t.dish_id, t.origin, t.grammar_part, t.position, t.ingredient, t.is_optional, h.rule_key
{%- endmacro %}

{#- Final dietary status per dish and rule: the steps of int_dietary_derived (documented there). Reads `labels`
    (dish_id, rule, status, source_column), `dishes` (dish_id, flavour_grammar), `hits` (the rows of
    dietary_ingredient_hits) and `llm` (gated LLM labels: dish_id, rule, status, label_version).
    A complete query with its own `with`. -#}
{% macro dietary_derived(labels, dishes, hits, llm) -%}
with labels as (
    select dish_id, rule, status, source_column, left(source_column, -7) as rule_key
    from {{ labels }}
),

structure as (
    -- known = the grammar is an object of arrays, lists at least one item, and every item names an ingredient
    select
        d.dish_id,
        {{ grammar_structure_known('d.flavour_grammar') }} as is_structure_known
    from {{ dishes }} as d
),

evidence as (
    select
        dish_id,
        rule_key,
        string_agg(distinct ingredient, '; ' order by ingredient)
            filter (where origin = 'grammar' and match_class = 'definite' and not is_optional) as required_hits,
        true as any_hit
    from {{ hits }}
    group by dish_id, rule_key
),

llm as (
    select dish_id, rule, status, label_version
    from {{ llm }}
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

-- the rule is covered by a definition: an LLM label never applies (step 4)
defined as (
    select distinct l.dish_id, i.rule
    from implications as i
    join labels as l on l.rule = i.source_rule and l.status in ('omit_on_request', 'compatible')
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
        ll.status as llm_status,
        ll.label_version as llm_label_version,
        case
            when l.status <> 'unknown' then 'label'
            when l.rule in ('shellfish_free', 'egg_free', 'soy_free') and e.required_hits is not null
                then 'ingredients'
            when im.implied_from is not null and s.is_structure_known and e.any_hit is null then 'implied'
            when df.dish_id is null and ll.status = 'not_compatible' then 'llm_draft'
            when df.dish_id is null and ll.status = 'compatible' and e.any_hit is null then 'llm_draft'
            else 'label'
        end as source
    from labels as l
    left join evidence as e on e.dish_id = l.dish_id and e.rule_key = l.rule_key
    left join structure as s on s.dish_id = l.dish_id
    left join implied as im on im.dish_id = l.dish_id and im.rule = l.rule
    left join llm as ll on ll.dish_id = l.dish_id and ll.rule = l.rule and l.status = 'unknown'
    left join defined as df on df.dish_id = l.dish_id and df.rule = l.rule
)

select
    dish_id,
    rule,
    case source
        when 'ingredients' then 'not_compatible'::public.dietary_status
        when 'implied' then 'compatible'::public.dietary_status
        when 'llm_draft' then llm_status
        else labelled_status
    end as status,
    source,
    case source
        when 'ingredients' then required_hits
        when 'implied' then implied_from
        when 'llm_draft' then llm_label_version
        else source_column
    end as derived_from,
    labelled_status,
    implied_from,
    (implied_from is not null and labelled_status = 'unknown' and source <> 'implied') as is_implied_blocked,
    is_structure_known,
    required_hits,
    any_hit as has_any_lexicon_hit
from decided
{%- endmacro %}
