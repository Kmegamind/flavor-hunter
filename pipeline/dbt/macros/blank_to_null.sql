{#- AC-11-44: a delivered text that is empty or holds only whitespace (spaces, tabs, line breaks) counts as empty.
    Returns the value trimmed of that whitespace, or null when nothing is left. The same character set is in the
    check on public.dishes.version_note (supabase/migrations/20261224200000_relabel_catalog.sql). -#}
{% macro blank_to_null(expr) -%}
nullif(btrim({{ expr }}, E' \t\n\r\f\x0B'), '')
{%- endmacro %}
