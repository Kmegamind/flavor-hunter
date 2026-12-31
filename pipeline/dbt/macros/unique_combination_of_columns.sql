{#- #428 (AC-11-112): the combination of `combination_of_columns` is unique (null counts as a value). Model-level
    generic test (as not_empty_string, kept with the macros); one failing row per repeated combination. -#}
{% test unique_combination_of_columns(model, combination_of_columns) %}
select {{ combination_of_columns | join(', ') }}, count(*) as n_rows
from {{ model }}
group by {{ combination_of_columns | join(', ') }}
having count(*) > 1
{% endtest %}
