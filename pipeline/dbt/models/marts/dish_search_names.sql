-- Every name a dish is found by in search (#175, AC-11-07, AC-01-10, AC-08-07): the table the app loads as
-- `dish_search_names`. One row per dish and normalised name (name_norm = flavor_pipeline.normalize.norm, the app's
-- search norm()); when several names share a key, the first kind and source below wins:
--   english  1  the catalog's own name (source catalog)
--   native   2  Wikidata labels, 3 Wikidata alt labels in the native language (CC0), via the dish's best COUNTED
--               Wikidata match (exact, alias, fuzzy_high; AC-11-06); 4 approved LLM drafts (raw.native_name_drafts
--               holds rows only after the spot check passed; Wikidata first, AC-08-21)
--   alias    5  the Wikidata English label, 6 its English aliases, 7 the WorldCuisines name and 8 aliases, via the
--               best counted match per source (WorldCuisines: search keys only, never displayed)
--   variant  11.. generated spellings of the native names and WorldCuisines aliases (simplified <-> traditional
--               Chinese, pinyin, Hepburn, Revised Romanization; source generated), after every name they came from
-- Non-English names get their key and BCP 47 tag from raw.search_name_forms (Python), joined on (name, raw_lang);
-- English names reuse the staging keys, which Python wrote with the same norm. Wikidata's English label and aliases
-- are tagged `en` only when written in Latin (some English aliases are in Cyrillic or Arabic script).
{%- set non_latin = "'[\u0370-\u1dff\u1f00-\u1fff\u2c00-\uffff\U00010000-\U0010ffff]'" %}
with best as (
    select dish_id, source, external_id
    from {{ ref('int_dish_external_matches') }}
    where is_counted and is_best_for_dish
),

-- non-English names with the language as their source gives it (the forms' join key)
named as (
    select b.dish_id, n.native_name as name, n.lang as raw_lang, 'native' as kind, 'wikidata' as source,
           2 as source_order
    from best as b
    join {{ source('raw_match', 'wd_native_labels') }} as n on n.qid = b.external_id
    where b.source = 'wikidata'

    union all
    select b.dish_id, n.native_name, n.lang, 'native', 'wikidata', 3
    from best as b
    join {{ source('raw_match', 'wd_native_altlabels') }} as n on n.qid = b.external_id
    where b.source = 'wikidata'

    union all
    select d.dish_id, d.native_name, d.lang, 'native', 'llm_draft', 4
    from {{ source('raw_match', 'native_name_drafts') }} as d

    union all
    select b.dish_id, a.alias, a.language, 'alias', 'worldcuisines', 8
    from best as b
    join {{ ref('stg_wc__aliases') }} as a on a.row_idx::text = b.external_id
    where b.source = 'worldcuisines'
),

from_forms as (
    select
        n.dish_id,
        f.form      as name,
        f.form_norm as name_norm,
        f.lang,
        case when f.kind = 'variant' then 'variant' else n.kind end            as kind,
        case when f.kind = 'variant' then 'generated' else n.source end        as source,
        case when f.kind = 'variant' then 10 + n.source_order else n.source_order end as source_order
    from named as n
    join {{ source('raw_match', 'search_name_forms') }} as f
        on f.name = n.name and coalesce(f.raw_lang, '') = coalesce(n.raw_lang, '')
),

english as (
    select c.dish_id, c.canonical_name as name, c.name_norm, 'en' as lang, 'english' as kind, 'catalog' as source,
           1 as source_order
    from {{ ref('stg_catalog__dishes') }} as c

    union all
    select b.dish_id, w.label, w.name_norm, case when w.label !~ {{ non_latin }} then 'en' end, 'alias', 'wikidata', 5
    from best as b
    join {{ ref('stg_wd__items') }} as w on w.qid = b.external_id
    where b.source = 'wikidata'

    union all
    select b.dish_id, a.alias, a.alias_norm, case when a.alias !~ {{ non_latin }} then 'en' end, 'alias', 'wikidata', 6
    from best as b
    join {{ ref('stg_wd__aliases') }} as a on a.qid = b.external_id
    where b.source = 'wikidata'

    union all
    select b.dish_id, w.name, w.name_norm, null, 'alias', 'worldcuisines', 7
    from best as b
    join {{ ref('stg_wc__dishes') }} as w on w.row_idx::text = b.external_id
    where b.source = 'worldcuisines'
),

ranked as (
    select
        x.*,
        row_number() over (
            partition by x.dish_id, x.name_norm
            order by x.source_order, x.name collate "C", x.lang collate "C" nulls last
        ) as rn
    from (select * from from_forms union all select * from english) as x
    join {{ ref('stg_catalog__dishes') }} as c on c.dish_id = x.dish_id
    where x.name_norm <> ''
)

select
    dish_id,
    name,
    name_norm,
    lang,
    kind,
    source
from ranked
where rn = 1
