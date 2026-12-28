{#- Data-quality summary of every run (#26, AC-11-10, AC-11-12). One long table with four sections:

    dietary_coverage  one row per rule x meal role x status (zero counts included): n dishes with that status,
                      n_total dishes of that meal role, share = n / n_total. is_highlight marks the `unknown` share
                      for mains: those mains are hidden from anyone following the rule (feeds AC-01-19).
    warn_check        one row per warn-severity check (AC-11-10): n failing items out of n_total checked, and the
                      sorted list of failing items ("dish_id | name | detail"). The singular tests in tests/warn/
                      read these rows with severity warn, so a failure is listed but never blocks the build.
    row_count         one row per pipeline model: n rows now, previous_n rows in the previous run (read from this
                      table before it is replaced; null on the first run), share = relative change. A change of
                      more than 10 % is the warn check row_count_drift.
    popularity_coverage  #259: one row per pop_source value (zero counts included) and one for the dishes with
                      pop_home_CN: n dishes of n_total dim_dish rows, share = n / n_total.

The chili and Sichuan-pepper checks use the same patterns as the 17-dimension audit (analysis/dim_audit/audit.py,
CHILI_RX and MILD_PEPPER_RX), so the counts are comparable with docs/research/2026-12-17-17-dim-audit.md §5.
Numbing ingredients come from dim_dish.numbing_ingredients (the shared ingredient lexicon). -#}

{%- set statuses = ['not_compatible', 'variant_only', 'unknown', 'omit_on_request', 'compatible'] -%}
{%- set dims = ['sweet', 'salty', 'sour_citrus', 'sour_ferment', 'umami', 'richness', 'chili_heat',
                'warm_earthy_spice', 'herbaceous_green', 'allium_pungent', 'hardness', 'elasticity',
                'fracturability', 'adhesiveness_viscosity', 'serving_temp', 'funky_ferment', 'bitter'] -%}
{%- set driver_dims = ['sour_ferment', 'fracturability', 'sour_citrus'] -%}
{%- set counted_models = ['stg_catalog__dishes', 'stg_wc__dishes', 'stg_wd__items', 'stg_places',
                          'dim_dish', 'dish_dietary', 'dish_ingredients', 'dish_aliases', 'dish_search_names',
                          'dish_external_refs',
                          'dim_place', 'region_priors'] -%}
{%- set chili_rx = "\\ychil(e|i|li)(e?s)?\\y|gochujang|gochugaru|sambal|harissa|sriracha|jalape|habanero|"
                   ~ "scotch bonnet|cayenne|bird'?s eye|\\ypiri\\y|berbere|mitmita|guajillo|\\yarbol|chipotle|"
                   ~ "\\yserrano\\y(?! ham)|nduja|tabasco|hot sauce|doubanjiang|la jiao|wasabi|\\ykimchi\\y|"
                   ~ "\\yaji\\y|ají|rocoto|chiltepin|pequin|fresno|thai chil|zhug|shatta|pili|biber|\\ypul\\y" -%}
{%- set mild_rx = "sichuan pepper|timur|bell pepper|sweet pepper|poblano|sweet chil" -%}
{%- set previous = load_relation(this) if execute else none -%}

with dishes as (
    select * from {{ ref('dim_dish') }}
),

n_dishes as (
    select count(*) as n from dishes
),

-- ------------------------------------------------------------------ dietary coverage (AC-11-12)
role_totals as (
    select meal_role, count(*) as n_total from dishes group by meal_role
),

status_counts as (
    select dd.rule, d.meal_role, dd.status::text as status, count(*) as n
    from {{ ref('dish_dietary') }} as dd
    join dishes as d using (dish_id)
    group by dd.rule, d.meal_role, dd.status
),

coverage as (
    select
        r.rule,
        t.meal_role,
        s.status,
        coalesce(c.n, 0) as n,
        t.n_total
    from (select distinct rule from {{ ref('dish_dietary') }}) as r
    cross join role_totals as t
    cross join (values {% for s in statuses %}('{{ s }}'){{ ',' if not loop.last }}{% endfor %}) as s (status)
    left join status_counts as c on c.rule = r.rule and c.meal_role = t.meal_role and c.status = s.status
),

-- ------------------------------------------------------------------ warn checks (AC-11-10)
ingredients as (
    select i.*, d.canonical_name
    from {{ ref('dish_ingredients') }} as i
    join dishes as d using (dish_id)
),

-- A non-optional chili ingredient in the grammar, but chili_heat = 0.
chili_ingredient_heat_0 as (
    select i.dish_id, i.dish_id || ' | ' || i.canonical_name || ' | '
        || string_agg(i.ingredient, '; ' order by i.tier, i.position) as item
    from ingredients as i
    join dishes as d using (dish_id)
    where not i.is_optional
      and i.ingredient ~* '{{ chili_rx | replace("'", "''") }}'
      and i.ingredient !~* '{{ mild_rx }}'
      and d.chili_heat = 0
    group by i.dish_id, i.canonical_name
),

-- A numbing ingredient (Sichuan pepper, timur, sansho, ...) listed as driving chili_heat: the definition says
-- numbing is not chili heat. Ingredients that also name a chili (e.g. "mala chili oil") are not counted.
sichuan_pepper_drives_chili_heat as (
    select i.dish_id, i.dish_id || ' | ' || i.canonical_name || ' | '
        || string_agg(i.ingredient, '; ' order by i.tier, i.position) as item
    from ingredients as i
    join dishes as d using (dish_id)
    where i.ingredient = any(d.numbing_ingredients)
      and 'chili_heat' = any(i.drives)
      and i.ingredient !~* '{{ chili_rx | replace("'", "''") }}'
    group by i.dish_id, i.canonical_name
),

-- A non-optional grammar item with prominence >= 0.3 drives the dimension, but the dish's value is 0.
grammar_driver_value_0 as (
    select i.dish_id, i.dish_id || ' | ' || i.canonical_name || ' | ' || v.dim || ': '
        || string_agg(i.ingredient || ' (' || i.prominence::text || ')', '; ' order by i.tier, i.position) as item
    from ingredients as i
    join dishes as d using (dish_id)
    cross join lateral (values
        {% for dim in driver_dims %}('{{ dim }}', d.{{ dim }}){{ ',' if not loop.last }}{% endfor %}
    ) as v (dim, value)
    where not i.is_optional
      and i.prominence >= 0.3
      and v.dim = any(i.drives)
      and v.value = 0
    group by i.dish_id, i.canonical_name, v.dim
),

-- A flavour or texture value that is not a multiple of 0.05 (the labelling grid).
value_off_grid as (
    select d.dish_id, d.dish_id || ' | ' || d.canonical_name || ' | ' || v.dim || ' = ' || v.value::text as item
    from dishes as d
    cross join lateral (values
        {% for dim in dims %}('{{ dim }}', d.{{ dim }}){{ ',' if not loop.last }}{% endfor %}
    ) as v (dim, value)
    where abs(v.value * 20 - round((v.value * 20)::numeric)::float8) > 1e-9
),

country_conflict as (
    select dish_id, dish_id || ' | ' || canonical_name || ' | ' || source || ' ' || external_id
        || ' (' || match_tier || '): catalog ' || country_code || ', external '
        || array_to_string(external_country_codes, ';') as item
    from {{ ref('int_country_conflicts') }}
),

course_conflict as (
    select dish_id, dish_id || ' | ' || canonical_name || ' | ' || source || ' ' || external_id
        || ' (' || match_tier || '): catalog ' || meal_role || ', external ' || external_course as item
    from {{ ref('int_course_conflicts') }}
),

near_duplicate as (
    select dish_id_a as dish_id, dish_id_a || ' | ' || canonical_name_a || ' | ' || reason || ' with '
        || dish_id_b || ' ' || canonical_name_b || ' (' || evidence || ')' as item
    from {{ ref('int_near_duplicates') }}
),

dish_without_country as (
    select dish_id, dish_id || ' | ' || canonical_name || ' | no country_code' as item
    from dishes
    where country_code is null
),

-- ------------------------------------------------------------------ row counts and drift
row_counts as (
    {% for m in counted_models -%}
    select '{{ m }}' as model_name, count(*) as n from {{ ref(m) }}
    {% if not loop.last %}union all
    {% endif %}
    {%- endfor %}
),

previous_counts as (
    {% if previous is not none -%}
    select check_name as model_name, n as previous_n
    from {{ previous }}
    where section = 'row_count'
    {%- else -%}
    select cast(null as text) as model_name, cast(null as bigint) as previous_n where false
    {%- endif %}
),

row_count_changes as (
    select
        c.model_name,
        c.n,
        p.previous_n,
        case when p.previous_n > 0 then (c.n - p.previous_n)::float8 / p.previous_n end as change
    from row_counts as c
    left join previous_counts as p using (model_name)
),

row_count_drift as (
    select model_name || ' | ' || previous_n || ' -> ' || n || ' | '
        || case when change is null then 'new rows'
                else to_char(change * 100, 'FMSG990.0') || '%' end as item
    from row_count_changes
    where previous_n is not null
      and (abs(change) > 0.10 or (previous_n = 0 and n > 0))
),

warn_items as (
    select 'chili_ingredient_heat_0' as check_name, item from chili_ingredient_heat_0
    union all select 'sichuan_pepper_drives_chili_heat', item from sichuan_pepper_drives_chili_heat
    union all select 'grammar_driver_value_0', item from grammar_driver_value_0
    union all select 'value_off_grid', item from value_off_grid
    union all select 'country_conflict', item from country_conflict
    union all select 'course_conflict', item from course_conflict
    union all select 'near_duplicate', item from near_duplicate
    union all select 'dish_without_country', item from dish_without_country
    union all select 'row_count_drift', item from row_count_drift
),

warn_checks as (
    select check_name, description, n_total
    from (values
        ('chili_ingredient_heat_0', 'non-optional chili ingredient in the grammar, chili_heat = 0', 1),
        ('sichuan_pepper_drives_chili_heat', 'numbing ingredient listed as driving chili_heat', 1),
        ('grammar_driver_value_0',
         'non-optional driver with prominence >= 0.3, value 0 (sour_ferment, fracturability, sour_citrus)', 1),
        ('value_off_grid', 'flavour or texture value not a multiple of 0.05', 1),
        ('country_conflict', 'catalog country differs from a counted external match', 1),
        ('course_conflict', 'meal role differs from the course of a counted external match', 1),
        ('near_duplicate', 'candidate duplicate pair in the catalog', 1),
        ('dish_without_country', 'dish without a country', 1),
        ('row_count_drift', 'model row count changed more than 10 % from the previous run', 0)
    ) as w (check_name, description, per_dish)
    cross join n_dishes
    cross join lateral (
        select case when w.per_dish = 1 then n_dishes.n
                    else (select count(*) from row_counts) end as n_total
    ) as t
),

-- ------------------------------------------------------------------ popularity coverage (#259)
popularity_coverage as (
    select 'pop_source:' || s.pop_source as coverage_key, count(d.dish_id) as n
    from (values ('wikimedia'), ('wikimedia_parent_x0.8'), ('none')) as s (pop_source)
    left join dishes as d on d.pop_source = s.pop_source
    group by s.pop_source
    union all
    select 'pop_home_cn', count(*) filter (where pop_home_cn is not null) from dishes
),

-- ------------------------------------------------------------------ native names (#365, AC-11-62, AC-11-63)
native_names as (
    select * from {{ ref('int_dish_native_names') }}
),

native_name_counts as (
    select n.name_source || ':' || case when n.is_native then 'passed' else 'alias' end as check_name,
           count(x.dish_id) as n,
           case when n.is_native then 'published as native names (allowed language, AC-11-62)'
                else 'published as search aliases (language not allowed, or the dish has no native name)' end
               as description
    from (values ('label', true), ('label', false), ('altlabel', true), ('altlabel', false), ('draft', true),
                 ('draft', false)) as n (name_source, is_native)
    left join native_names as x on x.name_source = n.name_source and x.is_native = n.is_native
    group by n.name_source, n.is_native

    union all
    select check_name, n, 'failing (country, language) pair: labels, alt labels and drafts in a language the '
                          || 'dish does not allow (top 25)'
    from (
        select check_name, count(*) as n
        from (
            select 'failed_pair:' || coalesce(country_code, '') || ':' || lang_primary as check_name
            from native_names
            where name_source <> 'correction' and not passes_language
        ) as f
        group by check_name
        order by count(*) desc, check_name collate "C"
        limit 25
    ) as p

    union all
    select 'dishes_lost_native', count(*), 'dishes with a Wikidata or draft native name, none of them in an allowed '
                                           || 'language, and no correction (deliberate null entries not counted)'
    from (
        select n.dish_id
        from native_names as n
        where not exists (select 1 from {{ source('raw_match', 'native_name_corrections') }} as z
                          where z.dish_id = n.dish_id and z.native_name is null)
        group by n.dish_id
        having bool_and(n.name_source <> 'correction') and not bool_or(n.passes_language)
    ) as l

    union all
    select 'dishes_with_native', count(distinct dish_id), 'dishes with a rank-1 native name'
    from {{ ref('dish_search_names') }}
    where native_rank = 1

    union all
    select 'native_name_none', count(*) filter (where native_name_none), 'dishes the corrections file marks as '
                                                                         || 'having no native name'
    from dishes

    union all
    select 'corrections:' || k.status, count(c.dish_id),
           case when k.status = 'skipped' then 'corrections for a dish id that is not a catalog dish (skipped)'
                else 'corrections of catalog dishes (names and null entries)' end
    from (values ('applied'), ('skipped')) as k (status)
    left join (
        select c.dish_id, case when d.dish_id is null then 'skipped' else 'applied' end as status
        from {{ source('raw_match', 'native_name_corrections') }} as c
        left join dishes as d on d.dish_id = c.dish_id
    ) as c on c.status = k.status
    group by k.status
),

warn_summary as (
    select
        w.check_name,
        w.description,
        w.n_total,
        count(i.item) as n,
        coalesce(array_agg(i.item order by i.item collate "C") filter (where i.item is not null),
                 '{}'::text[]) as failing_items
    from warn_checks as w
    left join warn_items as i using (check_name)
    group by w.check_name, w.description, w.n_total
)

select
    'dietary_coverage:' || rule || ':' || meal_role || ':' || status as summary_key,
    'dietary_coverage'                       as section,
    cast(null as text)                       as check_name,
    rule,
    meal_role,
    status,
    n,
    n_total,
    n::float8 / n_total                      as share,
    status = 'unknown' and meal_role = 'main' as is_highlight,
    cast(null as bigint)                     as previous_n,
    '{}'::text[]                             as failing_items,
    cast(null as text)                       as description
from coverage

union all
select
    'warn_check:' || check_name,
    'warn_check',
    check_name,
    null,
    null,
    null,
    n,
    n_total,
    case when n_total > 0 then n::float8 / n_total else 0 end,
    false,
    null,
    failing_items,
    description
from warn_summary

union all
select
    'row_count:' || model_name,
    'row_count',
    model_name,
    null,
    null,
    null,
    n,
    null,
    change,
    false,
    previous_n,
    '{}'::text[],
    null
from row_count_changes

union all
select
    'popularity_coverage:' || c.coverage_key,
    'popularity_coverage',
    c.coverage_key,
    null,
    null,
    null,
    c.n,
    n_dishes.n,
    case when n_dishes.n > 0 then c.n::float8 / n_dishes.n else 0 end,
    false,
    null,
    '{}'::text[],
    case when c.coverage_key = 'pop_home_cn' then 'dishes with pop_home_CN (dishes of China with a home score)'
         else 'dishes with this pop_source (none = no data, pop_global 0.05)' end
from popularity_coverage as c
cross join n_dishes

union all
select
    'native_names:' || c.check_name,
    'native_names',
    c.check_name,
    null,
    null,
    null,
    c.n,
    null,
    null,
    false,
    null,
    '{}'::text[],
    c.description
from native_name_counts as c
