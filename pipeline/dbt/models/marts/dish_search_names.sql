-- Every name a dish is found by in search (#175, AC-11-07, AC-01-10, AC-08-07): the table the app loads as
-- `dish_search_names`. One row per dish and normalised name (name_norm = flavor_pipeline.normalize.norm, the app's
-- search norm()); when several names share a key, the first kind and source below wins:
--   native   0  hand corrections (raw.native_name_corrections, source catalog; #365, AC-11-63)
--   english  1  the catalog's own name (source catalog)
--   native   2  Wikidata labels, 3 Wikidata alt labels, via the dish's best COUNTED Wikidata match (exact, alias,
--               fuzzy_high; AC-11-06); 4 approved LLM drafts (raw.native_name_drafts holds rows only after the spot
--               check passed). Only names in an allowed language of the dish count (AC-11-62,
--               int_dish_native_names.is_native)
--   alias    5  the Wikidata English label, 6 its English aliases, 7 the WorldCuisines name and 8 aliases, via the
--               best counted match per source (WorldCuisines: search keys only, never displayed)
--   variant  10.. generated spellings of the native names and WorldCuisines aliases (simplified <-> traditional
--               Chinese, pinyin, Hepburn, Revised Romanization; source generated), after every name they came from
--   alias    32.. labels and drafts that fail the language rule (AC-11-62; source unchanged): still found by search,
--               after every other name, and no variants are generated from them
-- native_rank (#365, AC-11-63, AC-08-27): 1, 2, ... on the native rows of a dish in display order: the correction;
-- then names in the main language of the dish's country; then the other allowed languages; within each group
-- labels, alt labels, drafts; then language tag and name by code point. Null on every other kind.
-- Non-English names get their key and BCP 47 tag from raw.search_name_forms (Python), joined on (name, raw_lang);
-- English names reuse the staging keys, which Python wrote with the same norm. Wikidata's English label and aliases
-- are tagged `en` only when written in Latin (some English aliases are in Cyrillic or Arabic script).
{%- set non_latin = "'[\u0370-\u1dff\u1f00-\u1fff\u2c00-\uffff\U00010000-\U0010ffff]'" %}
with best as (
    select dish_id, source, external_id
    from {{ ref('int_dish_external_matches') }}
    where is_counted and is_best_for_dish
),

-- non-English names with the language as their source gives it (the forms' join key); native candidates come with
-- the language rule applied (failing ones become aliases, ordered after every other name)
named as (
    select n.dish_id, n.name, n.raw_lang,
           case when n.is_native then 'native' else 'alias' end                  as kind,
           n.source,
           case when n.is_native then n.source_order else 30 + n.source_order end as source_order,
           n.is_native                                                           as makes_variants,
           n.is_main_language,
           n.name_source
    from {{ ref('int_dish_native_names') }} as n

    union all
    select b.dish_id, a.alias, a.language, 'alias', 'worldcuisines', 8, true, false, 'worldcuisines'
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
        case when f.kind = 'variant' then 10 + n.source_order else n.source_order end as source_order,
        n.is_main_language,
        n.name_source
    from named as n
    join {{ source('raw_match', 'search_name_forms') }} as f
        on f.name = n.name and coalesce(f.raw_lang, '') = coalesce(n.raw_lang, '')
    where f.kind <> 'variant' or n.makes_variants
),

english as (
    select c.dish_id, c.canonical_name as name, c.name_norm, 'en' as lang, 'english' as kind, 'catalog' as source,
           1 as source_order, false as is_main_language, 'english' as name_source
    from {{ ref('stg_catalog__dishes') }} as c

    union all
    select b.dish_id, w.label, w.name_norm, case when w.label !~ {{ non_latin }} then 'en' end, 'alias', 'wikidata', 5,
           false, 'english'
    from best as b
    join {{ ref('stg_wd__items') }} as w on w.qid = b.external_id
    where b.source = 'wikidata'

    union all
    select b.dish_id, a.alias, a.alias_norm, case when a.alias !~ {{ non_latin }} then 'en' end, 'alias', 'wikidata', 6,
           false, 'english'
    from best as b
    join {{ ref('stg_wd__aliases') }} as a on a.qid = b.external_id
    where b.source = 'wikidata'

    union all
    select b.dish_id, w.name, w.name_norm, null, 'alias', 'worldcuisines', 7, false, 'english'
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
),

kept as (
    select * from ranked where rn = 1
)

select
    dish_id,
    name,
    name_norm,
    lang,
    kind,
    source,
    case when kind = 'native' then
        row_number() over (
            partition by dish_id, kind = 'native'
            order by source_order = 0 desc, is_main_language desc,
                     case name_source when 'correction' then 0 when 'label' then 1 when 'altlabel' then 2 else 3 end,
                     lang collate "C", name collate "C"
        )
    end::smallint as native_rank
from kept
