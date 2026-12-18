{#- No mart column is sourced from an external table (#23, AC-11-06). Every mart model with a dish_id column
    (declared in its yml, or present in the database) must carry the model-level test `catalog_values_unchanged`,
    which fails if a column named like a catalog column holds anything but the catalog's value. This test reads
    only the project graph, so it does not depend on the order in which `dbt build` runs the marts.
    Fails with one row per mart model that lacks the test. -#}
{%- set missing = [] -%}
{%- if execute -%}
    {%- set guarded = [] -%}
    {%- for t in graph.nodes.values() if t.resource_type == 'test' -%}
        {%- if (t.test_metadata or {}).get('name') == 'catalog_values_unchanged' -%}
            {%- do guarded.extend(t.depends_on.nodes) -%}
        {%- endif -%}
    {%- endfor -%}
    {%- for n in graph.nodes.values() if n.resource_type == 'model' and 'marts' in n.fqn -%}
        {%- set has_dish_id = 'dish_id' in n.columns -%}
        {%- if not has_dish_id -%}
            {%- set rel = adapter.get_relation(database=n.database, schema=n.schema, identifier=n.alias) -%}
            {%- if rel is not none -%}
                {%- set has_dish_id = 'dish_id' in (adapter.get_columns_in_relation(rel) | map(attribute='name') | list) -%}
            {%- endif -%}
        {%- endif -%}
        {%- if has_dish_id and n.unique_id not in guarded -%}
            {%- do missing.append(n.name) -%}
        {%- endif -%}
    {%- endfor -%}
{%- endif -%}
{%- if missing %}
{%- for m in missing %}
select '{{ m }}' as mart_model, 'has dish_id but no catalog_values_unchanged test' as problem
{% if not loop.last %}union all{% endif %}
{%- endfor %}
{%- else %}
select cast(null as text) as mart_model, cast(null as text) as problem where false
{%- endif %}
