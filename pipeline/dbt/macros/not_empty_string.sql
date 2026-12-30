{#- #373 (AC-11-76 Delivered-name drafts, spec rule 4): a nullable text column holds null, never an empty or
    whitespace-only string (a blank label is stored as null). Generic test; one failing row per such value. -#}
{% test not_empty_string(model, column_name) %}
select {{ column_name }}
from {{ model }}
where {{ column_name }} is not null
  and btrim({{ column_name }}, E' \t\n\r\f\x0B') = ''
{% endtest %}
