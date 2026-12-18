-- Other names a dish is searched by (onboarding favourites search AC-01-10, catalog-first lookup AC-08-07): the
-- table the app loads as `dish_aliases`. Taken only from the dish's best COUNTED match per source (exact, alias,
-- fuzzy_high; AC-11-06), so a weaker second match never adds names:
--   Wikidata (CC0): the item's English label and aliases, and its native-language labels (int_dish_native_name_candidates)
--   WorldCuisines (no stated licence, SOURCE.md): the dish name and aliases, as search keys only, never displayed
-- One row per dish and normalised alias (first by source order below, then by byte order); names equal to the
-- dish's own name are left out. alias_norm: lexicon_norm (same rules as flavor_pipeline.normalize.norm) for Latin
-- names; native labels are only lower-cased and trimmed, because the punctuation rule would split letters with
-- combining marks (e.g. Javanese) apart.
with best as (
    select dish_id, source, external_id, external_name, tier
    from {{ ref('int_dish_external_matches') }}
    where is_counted and is_best_for_dish
),

candidates as (
    select b.dish_id, b.external_name as alias, 'en' as language, 'wikidata_label' as source, 1 as source_order,
           b.external_id, b.tier
    from best as b
    where b.source = 'wikidata'

    union all
    select b.dish_id, a.alias, 'en', 'wikidata_alias', 2, b.external_id, b.tier
    from best as b
    join {{ ref('stg_wd__aliases') }} as a on a.qid = b.external_id
    where b.source = 'wikidata'

    union all
    select b.dish_id, n.native_name, n.lang, 'wikidata_native_label', 3, b.external_id, b.tier
    from best as b
    join {{ ref('int_dish_native_name_candidates') }} as n on n.dish_id = b.dish_id and n.qid = b.external_id
    where b.source = 'wikidata'

    union all
    select b.dish_id, b.external_name, null, 'worldcuisines_name', 4, b.external_id, b.tier
    from best as b
    where b.source = 'worldcuisines'

    union all
    select b.dish_id, a.alias, nullif(a.language, ''), 'worldcuisines_alias', 5, b.external_id, b.tier
    from best as b
    join {{ ref('stg_wc__aliases') }} as a on a.row_idx::text = b.external_id
    where b.source = 'worldcuisines'
),

normalised as (
    select
        x.*,
        case when x.source = 'wikidata_native_label' then lower(trim(x.alias))
             else {{ lexicon_norm('x.alias') }} end as alias_norm,
        {{ lexicon_norm('c.canonical_name') }} as name_norm
    from candidates as x
    join {{ ref('stg_catalog__dishes') }} as c on c.dish_id = x.dish_id
),

ranked as (
    select
        *,
        row_number() over (partition by dish_id, alias_norm order by source_order, alias collate "C", external_id collate "C") as rn
    from normalised
    where alias_norm <> '' and alias_norm <> name_norm
)

select
    dish_id,
    alias,
    alias_norm,
    language,
    source,
    external_id,
    tier as match_tier,
    case when source like 'wikidata%' then 'CC0 1.0' else 'unstated' end as licence,
    source like 'wikidata%' as is_displayable
from ranked
where rn = 1
