{#- Fails for every non-null value outside [min_value, max_value] (inclusive). Used for the 17 dims (0..1). -#}
{% test in_range(model, column_name, min_value, max_value) %}
select {{ column_name }} as value
from {{ model }}
where {{ column_name }} < {{ min_value }} or {{ column_name }} > {{ max_value }}
{% endtest %}
