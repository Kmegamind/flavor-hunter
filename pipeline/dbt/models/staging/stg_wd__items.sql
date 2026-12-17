-- Wikidata dish items (reference source), non-dishes already removed. List columns as text[].
select
    qid,
    source,
    label,
    name_norm,
    name_key,
    sitelinks,
    enwiki     as enwiki_url,
    well_known as is_well_known,
    {{ jsonb_to_text_array('aliases') }}              as aliases,
    alias_count,
    {{ jsonb_to_text_array('countries_raw') }}        as countries_raw,
    {{ jsonb_to_text_array('country_codes') }}        as country_codes,
    {{ jsonb_to_text_array('country_names') }}        as country_names,
    {{ jsonb_to_text_array('country_region_hints') }} as country_region_hints,
    {{ jsonb_to_text_array('countries_unmapped') }}   as countries_unmapped,
    {{ jsonb_to_text_array('cuisines') }}             as cuisines,
    {{ jsonb_to_text_array('materials') }}            as materials,
    {{ jsonb_to_text_array('categories') }}           as categories,
    course_group,
    _loaded_at as loaded_at
from {{ source('raw', 'wd_items') }}
