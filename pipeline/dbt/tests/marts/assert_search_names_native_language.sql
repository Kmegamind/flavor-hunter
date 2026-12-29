{{ config(meta={'dagster': {'ref': {'name': 'dish_search_names'}}}) }}
-- meta.dagster.ref: Dagster shows this multi-model test as an asset check on that model (test_dagster_defs.py).
-- AC-11-62 (#365): no published native name is in a language outside its dish's allowed languages: the languages of
-- the dish's country_code (seed country_languages), of every region_countries country of its region, and zh for a
-- Chinese-diaspora dish (origin_kind diaspora or fusion, inspired by CN, TW, HK or MO). The language check of the
-- native-name scan, computed here from the seeds and the published rows, independently of int_dish_native_names.
-- Covers every native source, corrections included. Exemption (spec 5b6deb6): a native row whose name, language and
-- dish are those of a correction marked `pinned` in raw.native_name_corrections (the file as loaded) passes; any other
-- row passing only by exemption fails here, so every exempt row comes from a pinned entry. One row per failing name.
with seed_langs as (
    select s.country_code, l.lang
    from {{ ref('country_languages') }} as s
    cross join lateral unnest(string_to_array(s.languages, ';')) as l (lang)
),

allowed as (
    select d.dish_id, s.lang
    from {{ ref('dim_dish') }} as d
    join seed_langs as s on s.country_code = d.country_code

    union
    select d.dish_id, s.lang
    from {{ ref('dim_dish') }} as d
    join {{ ref('region_countries') }} as r on r.region = d.region
    join seed_langs as s on s.country_code = r.country_code

    union
    select d.dish_id, 'zh'
    from {{ ref('dim_dish') }} as d
    where d.origin_kind in ('diaspora', 'fusion')
      and d.inspired_by && array['CN', 'TW', 'HK', 'MO']::text[]
)

select n.dish_id, n.name, n.lang, n.source
from {{ ref('dish_search_names') }} as n
where n.kind = 'native'
  and not exists (
      select 1 from allowed as a
      where a.dish_id = n.dish_id and a.lang = lower(split_part(n.lang, '-', 1)))
  and not exists (
      select 1 from {{ source('raw_match', 'native_name_corrections') }} as p
      where p.pinned and p.dish_id = n.dish_id and p.native_name = n.name and p.lang = n.lang
        and n.source = 'catalog')
