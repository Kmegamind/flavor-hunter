{{ config(schema='intermediate', materialized='table') }}
-- LLM shellfish / egg / soy labels that passed the spot-check gate (#96, AC-11-15 [safety]), one row per catalog
-- dish and rule. raw.dietary_llm_labels holds only what flavor_pipeline/label/dietary.py let through:
-- `not_compatible` always, a rule's `compatible` only after its spot check of 100 stratified mains found zero false
-- `compatible`. int_dietary_derived applies a label only to a status still `unknown` after the catalog label,
-- ingredient evidence and definitions, and a `compatible` only when nothing matches the rule's lexicon at all.
-- Rows for dishes no longer in the catalog are dropped.
select
    l.dish_id,
    l.rule,
    l.status::public.dietary_status as status,
    l.source as rating_source,
    l.label_version,
    l.model,
    l.prompt_version
from {{ source('raw_dietary', 'dietary_llm_labels') }} as l
join {{ ref('stg_catalog__dishes') }} as d on d.dish_id = l.dish_id
where l.rule in ('shellfish_free', 'egg_free', 'soy_free')
  and l.source = 'llm_draft'
