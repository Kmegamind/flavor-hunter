{{ config(schema='intermediate', materialized='view') }}
-- #264 (AC-11-55 [safety]): the draft composition lives only in the schema of the draft models (`intermediate`).
-- One row per table or view named like a draft relation, and per draft column (flavour_grammar_draft,
-- draft_sha256), outside that schema. Exceptions: raw.composition_draft_approvals (the owner's passed spot check,
-- AC-11-56) and draft columns in `raw` (the relabel input and the approvals live there). A view, so it reads the
-- catalog when the test runs: the error-severity test in _int_draft.yml requires it to be empty, and
-- `flavor-pipeline publish` runs that test (publish.DRAFT_MODELS).
{%- set draft_schema = ref('int_composition_draft').schema %}
select (t.table_schema || '.' || t.table_name)::text as relation, 'draft relation outside intermediate'::text as problem
from information_schema.tables as t
where (t.table_name like '%composition\_draft%' or t.table_name like '%ingredients\_draft%'
       or t.table_name like '%dietary\_derived\_draft%')
  and t.table_schema <> '{{ draft_schema }}'
  and t.table_schema not like 'pg\_temp%'
  and not (t.table_schema = 'raw' and t.table_name = 'composition_draft_approvals')

union all

select (c.table_schema || '.' || c.table_name || '.' || c.column_name)::text, 'draft column outside intermediate'
from information_schema.columns as c
where c.column_name in ('flavour_grammar_draft', 'draft_sha256')
  and c.table_schema not in ('{{ draft_schema }}', 'raw')
  and c.table_schema not like 'pg\_temp%'
