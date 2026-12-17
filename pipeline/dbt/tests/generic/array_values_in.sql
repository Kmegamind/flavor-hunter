{#- `relationships` for a text[] column: every element must exist in to.field.
    Example: every code in stg_wd__items.country_codes must be a row of stg_countries. -#}
{% test array_values_in(model, column_name, to, field) %}
select v.value as missing_value
from {{ model }} m
cross join lateral unnest(m.{{ column_name }}) as v(value)
left join {{ to }} t on t.{{ field }} = v.value
where t.{{ field }} is null
{% endtest %}
