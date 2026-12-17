{#- A jsonb array of strings (how list cells arrive in raw) as a Postgres text[]; [] -> '{}'.
    text[] is easier to query: `'JP' = any(country_codes)`, `unnest(country_codes)`. -#}
{% macro jsonb_to_text_array(column) -%}
    array(select jsonb_array_elements_text({{ column }}))::text[]
{%- endmacro %}
