-- Dish origin rows (#210), one per dish and source (`curated` seed or gated `llm_draft`); merged in int_dish_origins.
select
    dish_id,
    source,
    origin_kind,
    {{ jsonb_to_text_array('inspired_by') }} as inspired_by,
    origin_story,
    origin_blurb,
    version,
    model,
    prompt_version,
    _loaded_at as loaded_at
from {{ source('origins', 'dish_origins') }}
