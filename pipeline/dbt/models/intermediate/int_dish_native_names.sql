{{ config(schema='intermediate', materialized='table') }}
-- Every native-name candidate of a catalog dish with the AC-11-62 language rule applied (#365): one row per dish,
-- name and language as the source gives it.
--   correction  raw.native_name_corrections (AC-11-63; source catalog, source order 0): always native (the dbt
--               tests stop the build when its language fails the rule or it has the English name's key)
--   label       Wikidata labels (source order 2) and alt labels (3) via the dish's best COUNTED Wikidata match
--   draft       approved LLM drafts (raw.native_name_drafts, source order 4)
-- A dish's allowed languages: the languages of its country_code (seed country_languages, from CLDR), those of every
-- region_countries country of its region, and zh for a Chinese-diaspora dish (origin_kind diaspora or fusion,
-- inspired by CN, TW, HK or MO). A label or draft passes when the primary subtag of its tag is allowed. A dish whose
-- correction is null (native_name_none) has no native name: its labels and drafts are published as aliases.
-- is_pinned (spec 5b6deb6): a pinned correction is native even when its language fails the rule; the exemption is
-- that one name only (passes_language stays the rule's verdict, so the tests can tell exempt rows apart).
-- `lang` is the BCP 47 tag of the name's as-written form (raw.search_name_forms; null when the script does not
-- match), the tag dish_search_names publishes.
with dishes as (
    select dish_id, country_code, region from {{ ref('stg_catalog__dishes') }}
),

seed_langs as (
    select
        s.country_code,
        l.lang,
        l.ord
    from {{ ref('country_languages') }} as s
    cross join lateral unnest(string_to_array(s.languages, ';')) with ordinality as l (lang, ord)
),

allowed as (
    select d.dish_id, s.lang
    from dishes as d
    join seed_langs as s on s.country_code = d.country_code

    union
    select d.dish_id, s.lang
    from dishes as d
    join {{ ref('region_countries') }} as r on r.region = d.region
    join seed_langs as s on s.country_code = r.country_code

    union
    select o.dish_id, 'zh'
    from {{ ref('int_dish_origins') }} as o
    where o.origin_kind in ('diaspora', 'fusion')
      and o.inspired_by && array['CN', 'TW', 'HK', 'MO']::text[]
),

main_lang as (
    select d.dish_id, s.lang as main_lang
    from dishes as d
    join seed_langs as s on s.country_code = d.country_code and s.ord = 1
),

corrections as (
    select c.*
    from {{ source('raw_match', 'native_name_corrections') }} as c
    join dishes as d on d.dish_id = c.dish_id
),

none_dishes as (
    select dish_id from corrections where native_name is null
),

best as (
    select dish_id, external_id as qid
    from {{ ref('int_dish_external_matches') }}
    where source = 'wikidata' and is_counted and is_best_for_dish
),

named as (
    select c.dish_id, c.native_name as name, c.lang as raw_lang, 'correction' as name_source, 'catalog' as source,
           0 as source_order, null::text as qid, c.pinned
    from corrections as c
    where c.native_name is not null

    union all
    select b.dish_id, n.native_name, n.lang, 'label', 'wikidata', 2, b.qid, false
    from best as b
    join {{ source('raw_match', 'wd_native_labels') }} as n on n.qid = b.qid

    union all
    select b.dish_id, n.native_name, n.lang, 'altlabel', 'wikidata', 3, b.qid, false
    from best as b
    join {{ source('raw_match', 'wd_native_altlabels') }} as n on n.qid = b.qid

    union all
    select d.dish_id, d.native_name, d.lang, 'draft', 'llm_draft', 4, null, false
    from {{ source('raw_match', 'native_name_drafts') }} as d
),

tagged as (
    select
        n.*,
        f.lang                                                       as lang,
        lower(split_part(coalesce(f.lang, n.raw_lang), '-', 1))      as lang_primary
    from named as n
    join dishes as d on d.dish_id = n.dish_id
    left join {{ source('raw_match', 'search_name_forms') }} as f
        on f.name = n.name and coalesce(f.raw_lang, '') = coalesce(n.raw_lang, '') and f.kind = 'as_written'
)

select
    t.dish_id || ':' || t.name_source || ':' || coalesce(t.raw_lang, '') || ':' || t.name as native_key,
    t.dish_id,
    t.name,
    t.raw_lang,
    t.lang,
    t.lang_primary,
    t.name_source,
    t.source,
    t.source_order,
    t.qid,
    t.pinned                                                              as is_pinned,
    d.country_code,
    a.lang is not null                                                    as passes_language,
    coalesce(t.lang_primary = m.main_lang, false)                       as is_main_language,
    case
        when t.name_source = 'correction' then true
        else a.lang is not null and t.lang is not null and nd.dish_id is null
    end                                                                    as is_native
from tagged as t
join dishes as d on d.dish_id = t.dish_id
left join allowed as a on a.dish_id = t.dish_id and a.lang = t.lang_primary
left join main_lang as m on m.dish_id = t.dish_id
left join none_dishes as nd on nd.dish_id = t.dish_id
