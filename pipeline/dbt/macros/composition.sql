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

{#- #431 (AC-11-107 Input hash [safety]): the input_sha256 of a relabel-era dish: sha256 (hex) of the UTF-8 text of
    jsonb_build_object('flavour_grammar', <grammar>, 'hidden_ingredient_risks', coalesce(<note>, ''))::text, where the
    grammar is the one the dietary derivation reads (the draft for a pending dish, the catalog grammar for a switched
    one). A Claude label applies only while its row's input_sha256 equals this value (AC-11-107 (b)). -#}
{% macro claude_input_sha256(grammar, note) -%}
encode(sha256(convert_to(jsonb_build_object('flavour_grammar', {{ grammar }},
                                            'hidden_ingredient_risks', coalesce({{ note }}, ''))::text, 'UTF8')), 'hex')
{%- endmacro %}

{#- #373 (AC-11-67 Later wrong [safety]): true when the approval of dish `dish_id` with time `approved_at` is voided:
    a `wrong` of that dish, at any hash, was recorded strictly later (a `wrong` verdict row of
    raw.composition_owner_reviews, or any row of raw.composition_refused_wrongs, released or not). Equal times (one
    gate run): the approval counts. The one SQL form of the rule, for stg_catalog__dishes (valid_approvals) and the
    dbt test assert_no_switch_on_wrong_verdict; the gate's Python twin is composition_draft._owner_approvals_query. -#}
{% macro approval_voided_by_later_wrong(dish_id, approved_at) -%}
(exists (select 1 from {{ source('raw', 'composition_owner_reviews') }} as lw_o
         where lw_o.dish_id = {{ dish_id }} and lw_o.verdict = 'wrong' and lw_o.recorded_at > {{ approved_at }})
 or exists (select 1 from {{ source('raw', 'composition_refused_wrongs') }} as lw_r
            where lw_r.dish_id = {{ dish_id }} and lw_r.recorded_at > {{ approved_at }}))
{%- endmacro %}

{#- The occurrences [first_word, last_word] of one lexicon-normalised phrase `phrase` (text) in `words` (text[], the
    words of a lexicon-normalised text): the lexicon matching of AC-11-51 (matching rule 2): whole words, the last
    word optionally followed by 's' or 'es'; a phrase ending in consonant + 'y' matches 'y' or 'ies'. A FROM item. -#}
{% macro phrase_spans(words, phrase) -%}
(
    select s.i as first_word, s.i + p.n - 1 as last_word
    from (select v, cardinality(v) as n from (select string_to_array({{ phrase }}, ' ') as v) as v0) as p
    cross join lateral generate_series(1, cardinality({{ words }}) - p.n + 1) as s (i)
    where p.n > 0
      and ({{ words }})[s.i:s.i + p.n - 2] = p.v[1:p.n - 1]
      and (({{ words }})[s.i + p.n - 1] = p.v[p.n]
           or (p.v[p.n] ~ '[^aeiou]y$' and ({{ words }})[s.i + p.n - 1] = left(p.v[p.n], -1) || 'ies')
           or (p.v[p.n] !~ '[^aeiou]y$'
               and ({{ words }})[s.i + p.n - 1] in (p.v[p.n] || 's', p.v[p.n] || 'es')))
)
{%- endmacro %}

{#- True when the normalised phrase `phrase` occurs in `words` outside every occurrence of the normalised phrases of
    `exceptions` (text[]): an occurrence inside an exception occurrence is ignored (lexicon matching rule 3). With
    `items` (int[], macro list_item_ids of the same text) an exception occurrence applies only when its words lie in
    one list item (AC-11-103, #410: the expansion rules; AC-11-105, #412: the lexicon, evidence exceptions); the
    phrase itself is matched as before. -#}
{% macro phrase_hit(words, phrase, exceptions, items=none) -%}
exists (
    select 1
    from {{ phrase_spans(words, phrase) }} as o
    where not exists (
        select 1
        from unnest({{ exceptions }}) as xp (phrase)
        cross join lateral {{ phrase_spans(words, 'xp.phrase') }} as xo
        where xo.first_word <= o.first_word and o.last_word <= xo.last_word
        {%- if items is not none %}
          and ({{ items }})[xo.first_word] = ({{ items }})[xo.last_word]
        {%- endif %}))
{%- endmacro %}

{#- AC-11-103 (#410, #418) [safety]: the list item of each word of a text, for `text` = the ORIGINAL text (item 1
    reads its characters before the fold): an int[] as long as string_to_array(lexicon_norm(text), ' ') (`words`, when
    given, is that array, already computed by the caller), non-decreasing, equal for two words exactly when they lie
    in one list item. Items end at every separator character (macro list_separator_class, generated from Python's
    unicodedata: no dependence on the database locale) and around each separator word `and`, `or`, `with`, `plus`
    (an `&` becomes `and` in the fold). Fail closed (every word its own item, so no exception of several words applies)
    when the text holds a character SQL lexicon_norm and Python norm may normalise differently (macro norm_gap_class,
    SQL = Python (c)), when it holds a character this database splits words at that is neither a separator nor a
    joiner (macro db_word_break_class: a letter the database's Unicode tables do not know, review B1 of #418; on a
    database that passes assert_database_alnum_matches_unicode every such character is a norm_gap character, so this
    branch only adds strictness there and has no Python twin), or when the words of the pieces are not the words of
    the whole text. A text with neither a separator character, such a character nor a separator word is one item
    (the common case, without splitting). The Python twin is lexicon.list_items. -#}
{% macro list_item_ids(text, words=none) -%}
(
    select case
        when t.x ~ {{ db_word_break_class() }}
            then array(select generate_series(1, cardinality(t.w)))
        when t.x !~ {{ list_split_class() }} and not (t.w && array['and', 'or', 'with', 'plus'])
            then array_fill(1, array[cardinality(t.w)])
        when t.x ~ {{ norm_gap_class() }}
            then array(select generate_series(1, cardinality(t.w)))
        else (
            select case when coalesce(array_agg(li.w order by li.k, li.j), '{}'::text[]) = t.w
                        then coalesce(array_agg(
                                 li.k * 100000 + 2 * li.c - case when li.sep then 1 else 0 end order by li.k, li.j),
                                 '{}'::int[])
                        else array(select generate_series(1, cardinality(t.w))) end
            from (
                select pc.k::int as k, wd.j, wd.w, wd.w in ('and', 'or', 'with', 'plus') as sep,
                       (count(*) filter (where wd.w in ('and', 'or', 'with', 'plus'))
                            over (partition by pc.k order by wd.j))::int as c
                from regexp_split_to_table(t.x, {{ list_separator_class() }}) with ordinality as pc (piece, k)
                cross join lateral unnest(string_to_array({{ lexicon_norm('pc.piece') }}, ' '))
                    with ordinality as wd (w, j)
            ) as li)
    end
    from (
        select l0.x, {{ words if words is not none else "string_to_array(" ~ lexicon_norm('l0.x') ~ ", ' ')" }} as w
        from (select ({{ text }})::text as x) as l0
    ) as t
)
{%- endmacro %}

{#- AC-11-55 (rewritten 2026-12-27, owner decisions, #264 and #355): the draft grammar of a pending dish, from its
    relabel grammar `grammar` (jsonb) and its description texts: canonical name `name`, `label` (variant_label), the
    `<variant>` part of `dish_id` and `note` (version_note). Three steps, one pass (an added item is never expanded
    again), "names" being the lexicon matching (macro phrase_hit, a rule's `exceptions` shielding its trigger):
    1. `item` rules of raw.draft_expansion_rules: a grammar item naming the trigger gets each `adds` ingredient that
       its tier does not already hold (lexicon-normalised text equal) appended to that tier.
    2. `description` rules: when a description text names the trigger and no draft item (after step 1) names the
       trigger or an added ingredient, each `adds` ingredient is appended to the rule's `tier`.
    3. Hidden forms in names: when the canonical name, label or `<variant>` part names a hidden form
       (raw.ingredient_lexicon) of egg, shellfish or soy (only these three: the step is unchanged by AC-11-87, so no
       draft_sha256 changes; the other rules with ingredient evidence, AC-11-13, have no hidden-form step; the rule's
       exceptions shield the hidden form in a name only within one list item, AC-11-105, #412) and no draft item
       (after steps 1 and 2) names a term or hidden form of that rule (the exceptions shield there wherever they lie,
       as before #412: list items would make an item name the rule more often and so add less, the choice of AC-11-103
       Description-rule check), that rule's ingredient (`egg`,
       `shellfish`, `soy`, each a term of its rule) is appended to `body`, so the draft status becomes
       not_compatible. Other rules' hidden forms in a name add nothing (the label-composition check flags them).
    Each new item is `{"ingredient": ..., "drives": []}` (not optional; no prominence: nothing is guessed), ordered by
    step, then (step 1) the first matching item, trigger and the rule's order. Original items are kept, a tier an
    addition needs is created, and a grammar nothing touches (or that is not an object) is returned unchanged, so its
    draft_sha256 does not change. Rules only add ingredients, so a draft status can only become not_compatible.
    Used by int_composition_draft and, for the switch, by stg_catalog__dishes: one rule, one macro. -#}
{% macro draft_expand(grammar, name, label, dish_id, note) -%}
(
    with src as (
        select ({{ grammar }})::jsonb as g
    ),

    -- w: the lexicon_norm words of each text; iw: their list items (AC-11-103, read on the original text), so that
    -- an exception of a rule shields its trigger only within one list item
    items as (
        select p.key as tier, e.pos, x.txt, string_to_array(x.txt, ' ') as w,
               {{ list_item_ids("e.item ->> 'ingredient'", "string_to_array(x.txt, ' ')") }} as iw
        from src
        cross join lateral jsonb_each(case when jsonb_typeof(src.g) = 'object' then src.g else '{}'::jsonb end)
            as p
        cross join lateral jsonb_array_elements(
            case when jsonb_typeof(p.value) = 'array' then p.value else '[]'::jsonb end)
            with ordinality as e (item, pos)
        cross join lateral (select {{ lexicon_norm("e.item ->> 'ingredient'") }} as txt) as x
        where jsonb_typeof(e.item -> 'ingredient') = 'string'
    ),

    descs as (
        select d.kind, f.w, {{ list_item_ids('d.txt', 'f.w') }} as iw
        from (values
            ('name', ({{ name }})::text),
            ('label', ({{ label }})::text),
            ('variant', case when strpos(({{ dish_id }})::text, '/') > 0
                             then substr(({{ dish_id }})::text, strpos(({{ dish_id }})::text, '/') + 1) end),
            ('note', ({{ note }})::text)) as d (kind, txt)
        cross join lateral (select string_to_array({{ lexicon_norm('d.txt') }}, ' ') as w) as f
        where d.txt is not null
    ),

    rules as (
        select
            r.trigger, r.scope, r.tier, r.adds, {{ lexicon_norm('r.trigger') }} as t,
            array(select {{ lexicon_norm('u.x') }} from unnest(r.exceptions) as u (x)) as exc
        from {{ source('raw_seed', 'draft_expansion_rules') }} as r
    ),

    item_added as (
        select i.tier, a.ingredient, min(i.pos) as pos, min(r.trigger) as trigger, min(a.n) as n
        from items as i
        join rules as r
          on r.scope = 'item'
         and r.t <> ''
         and {{ phrase_hit('i.w', 'r.t', 'r.exc', 'i.iw') }}
        cross join lateral unnest(r.adds) with ordinality as a (ingredient, n)
        where not exists (
            select 1 from items as x
            where x.tier = i.tier and x.txt = {{ lexicon_norm('a.ingredient') }})
        group by i.tier, a.ingredient
    ),

    -- the draft items after step 1: no list items, the Description-rule check of AC-11-103 (#418) matches
    -- exceptions as before #410
    after_items as (
        select w from items
        union all
        select string_to_array({{ lexicon_norm('ia.ingredient') }}, ' ') from item_added as ia
    ),

    desc_added as (
        select r.tier, a.ingredient, min(r.trigger) as trigger, min(a.n) as n
        from rules as r
        cross join lateral unnest(r.adds) with ordinality as a (ingredient, n)
        where r.scope = 'description'
          and r.t <> ''
          and exists (select 1 from descs as d where {{ phrase_hit('d.w', 'r.t', 'r.exc', 'd.iw') }})
          and not exists (
              select 1 from after_items as x
              where {{ phrase_hit('x.w', 'r.t', 'r.exc') }}
                 or exists (
                     select 1 from unnest(r.adds) as b (ingredient)
                     where {{ phrase_hit('x.w', lexicon_norm('b.ingredient'), "'{}'::text[]") }}))
        group by r.tier, a.ingredient
    ),

    after_descs as (
        select w from after_items
        union all
        select string_to_array({{ lexicon_norm('da.ingredient') }}, ' ') from desc_added as da
    ),

    -- the rules with ingredient evidence (AC-11-13) and the lexicon term each adds
    evidence_rules as (
        select k.rule_key, k.ingredient,
               array(select l.term from {{ source('raw', 'ingredient_lexicon') }} as l
                     where l.key = k.rule_key and l.kind = 'exception') as exc
        from (values ('egg', 'egg'), ('shellfish', 'shellfish'), ('soy', 'soy')) as k (rule_key, ingredient)
    ),

    hidden_added as (
        select h.rule_key, h.ingredient
        from evidence_rules as h
        where exists (
                select 1
                from descs as d
                join {{ source('raw', 'ingredient_lexicon') }} as l
                  on l.key = h.rule_key and l.kind = 'hidden_form'
                where d.kind in ('name', 'label', 'variant')
                  and {{ phrase_hit('d.w', 'l.term', 'h.exc', 'd.iw') }})
          and not exists (
                select 1
                from after_descs as x
                join {{ source('raw', 'ingredient_lexicon') }} as l
                  on l.key = h.rule_key and l.kind in ('term', 'hidden_form')
                where {{ phrase_hit('x.w', 'l.term', 'h.exc') }})
    ),

    added as (
        select tier, ingredient, 1 as step, pos, trigger, n from item_added
        union all
        select tier, ingredient, 2, 0::bigint, trigger, n from desc_added
        union all
        select 'body', ingredient, 3, 0::bigint, rule_key, 1::bigint from hidden_added
    )

    select case
        when jsonb_typeof((select g from src)) is distinct from 'object' or not exists (select 1 from added)
            then (select g from src)
        else (
            select jsonb_object_agg(
                p.key,
                case when p.value is null or jsonb_typeof(p.value) = 'array'
                     then coalesce(p.value, '[]'::jsonb) || coalesce(
                         (select jsonb_agg(jsonb_build_object('ingredient', ad.ingredient, 'drives', '[]'::jsonb)
                                           order by ad.step, ad.pos, ad.trigger, ad.n)
                          from added as ad where ad.tier = p.key),
                         '[]'::jsonb)
                     else p.value end)
            from (
                select e.key, e.value from src cross join lateral jsonb_each(src.g) as e
                union all
                select distinct ad.tier, null::jsonb from added as ad
                where not ((select g from src) ? ad.tier)
            ) as p)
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

-- AC-11-105 (#412): the list items (macro list_item_ids, AC-11-103, on the original text) of the texts where an
-- exception of several words occurs, computed once per such text; a one-word exception occurrence always lies in one
-- list item, so the other texts need none (speed only: the same rows as computing them for every text)
exception_items as materialized (
    select t.text_id, {{ list_item_ids('t.ingredient', 'w.w') }} as iw
    from texts as t
    join words as w on w.text_id = t.text_id
    where t.text_id in (
        select x.text_id from occurrences as x where x.kind = 'exception' and x.last_word > x.first_word)
),

-- lexicon matching rule 3 with AC-11-105 (#412) [safety]: an exception occurrence shields a term only when its words
-- lie in one list item of the original text; one that spans a separator shields nothing
hits as (
    select o.*
    from occurrences as o
    where o.kind in ('term', 'hidden_form', 'may_contain')
      and not exists (
          select 1
          from occurrences as x
          left join exception_items as ei on ei.text_id = x.text_id
          where x.kind = 'exception' and x.text_id = o.text_id and x.rule_key = o.rule_key
            and x.first_word <= o.first_word and o.last_word <= x.last_word
            and (x.first_word = x.last_word or ei.iw[x.first_word] = ei.iw[x.last_word]))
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

{#- AC-11-91 with AC-11-105 (#412) [safety]: true when the text with words `words` (text[]) and list items `items`
    (int[], macro list_item_ids) holds a definite lexicon match of rule `rule_key` (a `term` or `hidden_form` of
    raw.ingredient_lexicon, outside every occurrence of the rule's `exceptions` that lies within one list item) that no
    free-from phrase of the rule stops. `free_from` is a relation (rule_key, phrase: lexicon-normalised). A phrase
    occurrence stops a match only when the phrase's words lie in one list item and the match's words lie in that same
    list item; a spanning phrase stops nothing, and a match in another list item or spanning a separator still counts.
    The Python reference is pipeline/tests/list_item_reference.py (free_from_evidence). -#}
{% macro definite_match_not_stopped(words, items, rule_key, free_from) -%}
exists (
    select 1
    -- `offset 0` keeps the words and list items one value per call (an inlined expression would be computed again
    -- for every candidate occurrence; speed only)
    from (select ({{ words }})::text[] as w, ({{ items }})::int[] as iw offset 0) as dm_t
    cross join {{ source('raw', 'ingredient_lexicon') }} as dm_l
    cross join lateral {{ phrase_spans('dm_t.w', 'dm_l.term') }} as dm_o
    where dm_l.key = {{ rule_key }} and dm_l.kind in ('term', 'hidden_form')
      and not exists (
          select 1
          from {{ source('raw', 'ingredient_lexicon') }} as dm_x
          cross join lateral {{ phrase_spans('dm_t.w', 'dm_x.term') }} as dm_xo
          where dm_x.key = {{ rule_key }} and dm_x.kind = 'exception'
            and dm_xo.first_word <= dm_o.first_word and dm_o.last_word <= dm_xo.last_word
            and dm_t.iw[dm_xo.first_word] = dm_t.iw[dm_xo.last_word])
      and not exists (
          select 1
          from {{ free_from }} as dm_f
          cross join lateral {{ phrase_spans('dm_t.w', 'dm_f.phrase') }} as dm_fo
          where dm_f.rule_key = {{ rule_key }}
            and dm_t.iw[dm_fo.first_word] = dm_t.iw[dm_fo.last_word]
            and dm_t.iw[dm_o.first_word] = dm_t.iw[dm_fo.first_word]
            and dm_t.iw[dm_o.last_word] = dm_t.iw[dm_fo.first_word]))
{%- endmacro %}

{#- Final dietary status per dish and rule: the steps of int_dietary_derived (documented there). Reads `labels`
    (dish_id, rule, status, source_column), `dishes` (dish_id, flavour_grammar), `hits` (the rows of
    dietary_ingredient_hits) and `llm` (gated LLM labels: dish_id, rule, status, label_version), plus the dbt seed
    `wheat_evidence` and the lexicon's `gluten` exceptions (gluten's evidence, AC-11-80). A complete query with its own `with`.
    `claude` (#431, AC-11-107): the relation int_dietary_claude_labels, for the catalog model only; the draft model
    passes none, so a pending dish never gets a Claude label (AC-11-107 Pending dishes). -#}
{% macro dietary_derived(labels, dishes, hits, llm, claude=none) -%}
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

-- AC-11-90, AC-11-91 (#394), AC-11-105 (#412) [safety]: peanut, tree nut and sesame evidence is a required definite
-- lexicon match (the `hits` rows above, the same as the nine rules of AC-11-87) that no free-from phrase of that rule
-- stops: a phrase occurrence stops only the definite matches whose words lie in its own list item, and only when its
-- own words lie in one list item (macro definite_match_not_stopped). The phrases come only from the dbt seed
-- `nut_sesame_evidence` (kind `free_from`) and are matched by the lexicon matching (macros lexicon_norm and
-- phrase_spans: whole words, plural s / es on the last word). A free-from phrase stops this evidence only; it never
-- removes a lexicon hit, so the implied and LLM steps (any_hit) and the AC-11-09 gate see the item as before.
-- nut_sesame_hits = the matching items, sorted, joined by '; '.
nut_sesame_free_from as (
    select rule as rule_key, {{ lexicon_norm('phrase') }} as phrase
    from {{ ref('nut_sesame_evidence') }}
    where kind = 'free_from'
      and rule in ('peanut', 'treenut', 'sesame')
      and coalesce(trim(phrase), '') <> ''
),

-- the required definite hits of the three rules with their words and list items, computed once per row
nut_sesame_texts as materialized (
    select h.dish_id, h.rule_key, h.ingredient, x.w, {{ list_item_ids('h.ingredient', 'x.w') }} as iw
    from {{ hits }} as h
    cross join lateral (select string_to_array({{ lexicon_norm('h.ingredient') }}, ' ') as w) as x
    where h.rule_key in ('peanut', 'treenut', 'sesame')
      and h.origin = 'grammar' and h.match_class = 'definite' and not h.is_optional
),

nut_sesame as (
    select h.dish_id, h.rule_key, string_agg(distinct h.ingredient, '; ' order by h.ingredient) as nut_sesame_hits
    from nut_sesame_texts as h
    where {{ definite_match_not_stopped('h.w', 'h.iw', 'h.rule_key', 'nut_sesame_free_from') }}
    group by h.dish_id, h.rule_key
),

-- AC-11-80, AC-11-81, AC-11-85, AC-11-86 (#327, #376, #379) [safety]: gluten's ingredient evidence is a gluten
-- evidence match only. Every list comes from the dbt seed `wheat_evidence` (kinds term, sauce_term, sauce_context,
-- exception) and the lexicon's `gluten` exceptions (raw.ingredient_lexicon); none is named here. A grammar item that
-- is not explicitly `"optional": true` has a gluten evidence match when
--   (a) a `term` occurs in its lexicon-normalised text (whole words, plural s / es) outside every evidence exception
--       occurrence that lies within one list item (macro phrase_hit with list_item_ids, AC-11-105, #412), or
--   (b) it has a soy-sauce match: a `sauce_term` occurs outside every evidence exception (within one list item, the
--       same), and either the whole normalised text is that sauce term or a `sauce_context` row occurs in the same
--       text.
-- The evidence exceptions only stop this evidence; they never touch the lexicon hits above. The hidden-ingredient
-- note never counts. gluten_hits = the matching items, sorted, joined by '; '.
gluten_seed as (
    select kind, phrase
    from {{ ref('wheat_evidence') }}
),

gluten_exceptions as (
    select coalesce(array_agg(phrase), '{}'::text[]) as exc
    from (
        select phrase from gluten_seed where kind = 'exception'
        union
        select term from {{ source('raw', 'ingredient_lexicon') }} where key = 'gluten' and kind = 'exception'
    ) as e
),

-- A speed-up only: an occurrence of a term or sauce term starts with its first word, written exactly or (for a
-- one-word phrase) with its plural ending, so an item holding none of these words cannot match and is skipped.
gluten_first_words as (
    select coalesce(array_agg(distinct f.word), '{}'::text[]) as words
    from gluten_seed as t
    cross join lateral (
        select split_part(t.phrase, ' ', 1) as word
        union all
        select v from unnest(array[t.phrase || 's', t.phrase || 'es', left(t.phrase, -1) || 'ies']) as v
        where t.phrase not like '% %'
    ) as f
    where t.kind in ('term', 'sauce_term')
),

gluten_item_texts as (
    select
        d.dish_id,
        e.item ->> 'ingredient' as ingredient,
        string_to_array({{ lexicon_norm("e.item ->> 'ingredient'") }}, ' ') as w
    from {{ dishes }} as d
    cross join lateral jsonb_each(
        case when jsonb_typeof(d.flavour_grammar) = 'object' then d.flavour_grammar else '{}'::jsonb end) as gp
    cross join lateral jsonb_array_elements(
        case when jsonb_typeof(gp.value) = 'array' then gp.value else '[]'::jsonb end) as e (item)
    where jsonb_typeof(e.item -> 'ingredient') = 'string'
      and not coalesce(e.item -> 'optional' = 'true'::jsonb, false)
),

gluten_items as materialized (
    select i.*, {{ list_item_ids('i.ingredient', 'i.w') }} as iw
    from gluten_item_texts as i
    cross join gluten_first_words as f
    where i.w && f.words
),

gluten as (
    select i.dish_id, string_agg(distinct i.ingredient, '; ' order by i.ingredient) as gluten_hits
    from gluten_items as i
    cross join gluten_exceptions as x
    where exists (
            select 1 from gluten_seed as t
            where t.kind = 'term' and {{ phrase_hit('i.w', 't.phrase', 'x.exc', 'i.iw') }})
       or exists (
            select 1 from gluten_seed as t
            where t.kind = 'sauce_term'
              and {{ phrase_hit('i.w', 't.phrase', 'x.exc', 'i.iw') }}
              and (array_to_string(i.w, ' ') = t.phrase
                   or exists (select 1 from gluten_seed as c
                              where c.kind = 'sauce_context'
                                and exists (select 1 from {{ phrase_spans('i.w', 'c.phrase') }} as o))))
    group by i.dish_id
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
        gl.gluten_hits,
        ns.nut_sesame_hits,
        coalesce(e.any_hit, false) as any_hit,
        coalesce(s.is_structure_known, false) as is_structure_known,
        im.implied_from,
        ll.status as llm_status,
        ll.label_version as llm_label_version,
        case
            -- AC-11-94 (#399) [safety]: a labelled `omit_on_request` still meets the evidence steps below (a required
            -- item cannot be left out on request, so evidence makes it not_compatible: the strict direction only);
            -- without evidence it stays as labelled (the branch after the gluten step). Every other label is kept.
            when l.status not in ('unknown', 'omit_on_request') then 'label'
            -- AC-11-13, AC-11-87 (#391): the nine rules whose evidence is a required definite lexicon match
            when l.rule in ('shellfish_free', 'egg_free', 'soy_free', 'pork_free', 'halal', 'fish_free',
                            'dairy_free', 'vegetarian', 'vegan')
                 and e.required_hits is not null
                then 'ingredients'
            -- AC-11-90, AC-11-91 (#394): peanut, tree nut and sesame, outside items with a free-from phrase
            when l.rule in ('peanut_free', 'tree_nut_free', 'sesame_free') and ns.nut_sesame_hits is not null
                then 'ingredients'
            when l.rule = 'gluten_free' and gl.gluten_hits is not null then 'ingredients'
            -- AC-11-94: a labelled `omit_on_request` without evidence is kept; the implied and LLM steps fill only
            -- `unknown`
            when l.status <> 'unknown' then 'label'
            when im.implied_from is not null and s.is_structure_known and e.any_hit is null then 'implied'
            when df.dish_id is null and ll.status = 'not_compatible' then 'llm_draft'
            when df.dish_id is null and ll.status = 'compatible' and e.any_hit is null then 'llm_draft'
            else 'label'
        end as source
    from labels as l
    left join evidence as e on e.dish_id = l.dish_id and e.rule_key = l.rule_key
    left join gluten as gl on gl.dish_id = l.dish_id and l.rule = 'gluten_free'
    left join nut_sesame as ns on ns.dish_id = l.dish_id and ns.rule_key = l.rule_key
        and l.rule in ('peanut_free', 'tree_nut_free', 'sesame_free')
    left join structure as s on s.dish_id = l.dish_id
    left join implied as im on im.dish_id = l.dish_id and im.rule = l.rule
    left join llm as ll on ll.dish_id = l.dish_id and ll.rule = l.rule and l.status = 'unknown'
    left join defined as df on df.dish_id = l.dish_id and df.rule = l.rule
),

pre as (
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
        when 'ingredients' then case
            when rule = 'gluten_free' then gluten_hits
            when rule in ('peanut_free', 'tree_nut_free', 'sesame_free') then nut_sesame_hits
            else required_hits end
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
)
{%- if claude is none %}

select * from pre
{%- else %},

-- #431 (AC-11-107 Application [safety]): step 4 for the Claude labels of the relabel-era dishes, all 13 rules.
-- A stored row (int_dietary_claude_labels, combined status of AC-11-109) is a gated row when (a) its dish is
-- switched, (b) its input_sha256 is the dish's current one, and (d) its combined status is `not_compatible`, or
-- `compatible` with its batch (label_version, rule) approved and no recorded `wrong` on it (AC-11-110 Block).
-- `materialized`: computed once (a view with correlated checks), never re-run per derived row.
claude_gated as materialized (
    select c.dish_id, c.rule, c.combined_status as status, c.label_version
    from {{ claude }} as c
    where c.is_switched
      and c.is_input_current
      and (c.combined_status = 'not_compatible'
           or (c.combined_status = 'compatible' and c.is_batch_approved and not c.is_batch_blocked))
),

-- (c) the status is still `unknown` after the catalog label, ingredient evidence and definitions (source `label`);
-- (d) a `compatible` only with no lexicon hit at all (term, hidden form or may-contain, optional or not, risk note
-- included), as step 4 does; (f) no rule whose definition covers this one is `omit_on_request` or `compatible`
claude_ok as materialized (
    select p.dish_id, p.rule, k.status, k.label_version
    from pre as p
    join claude_gated as k on k.dish_id = p.dish_id and k.rule = p.rule
    left join defined as df on df.dish_id = p.dish_id and df.rule = p.rule
    where p.status = 'unknown'
      and p.source = 'label'
      and df.dish_id is null
      and (k.status = 'not_compatible' or not p.has_any_lexicon_hit)
),

-- (e) AC-11-09, 07 AC-07-09: a Claude `compatible` of these rules needs every prerequisite `compatible` in the final
-- statuses, computed in dependency order: shellfish before fish (the legacy fish rule covers shellfish); fish, pork
-- and shellfish before vegetarian; vegetarian, dairy, fish, pork, shellfish and egg before vegan; pork before halal
claude_prerequisites (rule, prerequisites, level) as (
    values ('fish_free', array['shellfish_free'], 1),
           ('halal', array['pork_free'], 1),
           ('vegetarian', array['fish_free', 'pork_free', 'shellfish_free'], 2),
           ('vegan', array['vegetarian', 'dairy_free', 'fish_free', 'pork_free', 'shellfish_free', 'egg_free'], 3)
),

-- only the dishes with a Claude row past (a) to (d) and (f) go through the levels: with no stored or no gated
-- rows this step costs almost nothing (the other dishes keep their `pre` rows unchanged)
claude_dishes as materialized (
    select distinct dish_id from claude_ok
),

-- level 0: every Claude `not_compatible`, and every Claude `compatible` of a rule without prerequisites
claude_level0 as (
    select
        p.dish_id,
        p.rule,
        k.status as claude_status,
        k.label_version as claude_version,
        q.prerequisites,
        q.level,
        coalesce(k.status = 'not_compatible' or (k.status = 'compatible' and q.rule is null), false) as is_applied,
        case when k.status = 'not_compatible' or (k.status = 'compatible' and q.rule is null) then k.status
             else p.status end as final_status
    from pre as p
    join claude_dishes as d on d.dish_id = p.dish_id
    left join claude_ok as k on k.dish_id = p.dish_id and k.rule = p.rule
    left join claude_prerequisites as q on q.rule = p.rule
),
{%- for level in [1, 2, 3] %}

claude_ok_rules{{ level - 1 }} as (
    select dish_id, array_agg(rule) filter (where final_status = 'compatible') as ok_rules
    from claude_level{{ level - 1 }}
    group by dish_id
),

claude_level{{ level }} as (
    select
        c.dish_id,
        c.rule,
        c.claude_status,
        c.claude_version,
        c.prerequisites,
        c.level,
        c.is_applied or x.is_now as is_applied,
        case when x.is_now then c.claude_status else c.final_status end as final_status
    from claude_level{{ level - 1 }} as c
    left join claude_ok_rules{{ level - 1 }} as o on o.dish_id = c.dish_id
    cross join lateral (
        select coalesce(c.level = {{ level }} and c.claude_status = 'compatible'
                        and c.prerequisites <@ coalesce(o.ok_rules, '{}'::text[]), false) as is_now) as x
){{ ',' if not loop.last }}
{%- endfor %}

select
    p.dish_id,
    p.rule,
    case when c.is_applied then c.claude_status else p.status end as status,
    case when c.is_applied then 'claude_label' else p.source end as source,
    case when c.is_applied then c.claude_version else p.derived_from end as derived_from,
    p.labelled_status,
    p.implied_from,
    p.is_implied_blocked,
    p.is_structure_known,
    p.required_hits,
    p.has_any_lexicon_hit
from pre as p
left join claude_level3 as c on c.dish_id = p.dish_id and c.rule = p.rule
{%- endif %}
{%- endmacro %}
