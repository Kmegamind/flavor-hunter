-- Counted external matches (exact, alias, fuzzy_high; AC-11-06): the table the app loads as `dish_external_refs`.
-- fuzzy_review and related_contains never count and are left out. Reference only: nothing here changes a
-- catalog value. Wikidata rows carry the item URL, the English Wikipedia URL and the number of Wikipedia language
-- editions (sitelinks; the popular baseline's tie-break, AC-11-24). WorldCuisines states no licence.
select
    m.match_key as ref_key,
    m.dish_id,
    m.source,
    m.external_id,
    m.external_name,
    m.tier,
    m.tier_rank,
    m.score,
    m.via,
    m.country_agree,
    m.is_best_for_dish,
    m.is_best_for_external,
    m.matcher_version,
    case when m.source = 'wikidata' then 'https://www.wikidata.org/wiki/' || m.external_id end as external_url,
    w.enwiki_url,
    w.sitelinks as wd_sitelinks,
    case m.source when 'wikidata' then 'CC0 1.0' else 'unstated' end as licence
from {{ ref('int_dish_external_matches') }} as m
left join {{ ref('stg_wd__items') }} as w
    on m.source = 'wikidata' and w.qid = m.external_id
where m.is_counted
