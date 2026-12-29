{{ config(schema='intermediate', materialized='table') }}
-- Native-name candidates for feature 08 (AC-11-07): Wikidata labels (CC0) taken only through the dish's best COUNTED
-- Wikidata match (exact, alias or fuzzy_high) that pass the native-name language rule (AC-11-62, #365:
-- int_dish_native_names.is_native, so a dish with native_name_none has none). Candidates only: 08 decides what to
-- show (AC-08-21, AC-08-22, AC-08-27).
select
    m.dish_id || ':' || n.lang || ':' || n.native_name as candidate_key,
    m.dish_id,
    m.external_id                                       as qid,
    n.lang,
    n.native_name,
    m.tier                                              as match_tier,
    n.source,
    n.licence
from {{ ref('int_dish_external_matches') }} as m
join {{ source('raw_match', 'wd_native_labels') }} as n
    on n.qid = m.external_id
join {{ ref('int_dish_native_names') }} as p
    on p.dish_id = m.dish_id and p.name_source = 'label' and p.raw_lang = n.lang and p.name = n.native_name
where m.source = 'wikidata'
  and m.is_counted
  and m.is_best_for_dish
  and p.is_native
