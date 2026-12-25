{#- External values never overwrite catalog values (#23, AC-11-06). Model-level test for any model with a dish_id:
    every column that has the same name and data type as a column of stg_catalog__dishes must hold the catalog's
    value for that dish. Fails with one row per dish and differing column. A column holding an external value
    must therefore use its own name (e.g. wikidata_country_codes), never a catalog column name.
    Not compared: the key and row metadata (dish_id; `source` = which dataset a row came from; loaded_at), and
    columns whose name matches but whose type differs (give a changed type a new name too).
    `exclude`: further columns that share a catalog name by contract but hold another value on purpose (e.g.
    dish_search_names.name_norm: the key of each search name, not of the dish's own name). -#}
{% test catalog_values_unchanged(model, exclude=[]) %}
{%- set catalog = ref('stg_catalog__dishes') -%}
{%- set shared = [] -%}
{%- if execute -%}
    {%- set catalog_types = {} -%}
    {%- for c in adapter.get_columns_in_relation(catalog) -%}
        {%- do catalog_types.update({c.name: c.data_type}) -%}
    {%- endfor -%}
    {%- for c in adapter.get_columns_in_relation(model) -%}
        {%- if c.name not in ('dish_id', 'source', 'loaded_at') and c.name not in exclude
              and catalog_types.get(c.name) == c.data_type -%}
            {%- do shared.append(c.name) -%}
        {%- endif -%}
    {%- endfor -%}
{%- endif -%}
{%- if shared %}
{#- The catalog view merges the relabel and is heavy: evaluate it (and the model) once, joined once, and let every
    per-column branch read that result (Postgres 12+ `as materialized`). Same rows as one left join per column. #}
with joined as materialized (
    select m.dish_id,
        {%- for col in shared %}
        m.{{ adapter.quote(col) }} as {{ adapter.quote('m__' ~ col) }},
        c.{{ adapter.quote(col) }} as {{ adapter.quote('c__' ~ col) }}{{ ',' if not loop.last }}
        {%- endfor %}
    from {{ model }} as m
    left join {{ catalog }} as c on c.dish_id = m.dish_id
)
{%- for col in shared %}
select j.dish_id, '{{ col }}' as column_name, j.{{ adapter.quote('m__' ~ col) }}::text as model_value,
       j.{{ adapter.quote('c__' ~ col) }}::text as catalog_value
from joined as j
where j.{{ adapter.quote('m__' ~ col) }} is distinct from j.{{ adapter.quote('c__' ~ col) }}
{% if not loop.last %}union all{% endif %}
{%- endfor %}
{%- else %}
select cast(null as text) as dish_id, cast(null as text) as column_name where false
{%- endif %}
{% endtest %}
