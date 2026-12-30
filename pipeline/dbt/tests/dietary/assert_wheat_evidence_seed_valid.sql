{{ config(severity='error') }}
-- AC-11-80 (#327, rewritten for #376, #379) [safety]: the gluten evidence list, the dbt seed `wheat_evidence`
-- (data/seed/dietary/wheat_evidence.csv: kind, phrase, note; the #327 name is kept), is well formed. One row per
-- problem:
--   a null or blank kind or phrase (allowed null rate 0); a kind other than `term`, `sauce_term`, `sauce_context`
--   or `exception`; a repeated phrase; a phrase that is not equal to its own lexicon normalisation (macro
--   lexicon_norm, matching rule 1); no `term` row; a `term` that is neither a `term` nor a `hidden_form` of the
--   lexicon's `gluten` rule in raw.ingredient_lexicon (so the AC-11-09 gate sees every term this evidence sees); a
--   `sauce_term` that is not a `term` of the lexicon's `soy` rule (AC-11-85); an `exception` that contains no
--   occurrence of a `term` or `sauce_term` row, or two occurrences of `term` rows, or two of `sauce_term` rows
--   (matching rule 2, macro phrase_spans; one of each, as in `wheat free soy`, is allowed).
-- Select only; Postgres 15 compatible. pipeline/tests/test_wheat_evidence.py breaks a copy once per problem and
-- reads the `problem` column.
with seed as (
    select kind, phrase
    from {{ ref('wheat_evidence') }}
),

terms as (
    select phrase
    from seed
    where kind = 'term' and coalesce(trim(phrase), '') <> ''
),

sauce_terms as (
    select phrase
    from seed
    where kind = 'sauce_term' and coalesce(trim(phrase), '') <> ''
),

gluten_lexicon as (
    select term
    from {{ source('raw', 'ingredient_lexicon') }}
    where key = 'gluten' and kind in ('term', 'hidden_form')
),

soy_terms as (
    select term
    from {{ source('raw', 'ingredient_lexicon') }}
    where key = 'soy' and kind = 'term'
),

exceptions as (
    select kind, phrase, string_to_array({{ lexicon_norm('phrase') }}, ' ') as w
    from seed
    where kind = 'exception' and coalesce(trim(phrase), '') <> ''
),

exception_counts as (
    select
        x.kind,
        x.phrase,
        (select count(*) from terms as t cross join lateral {{ phrase_spans('x.w', 't.phrase') }} as o) as n_terms,
        (select count(*) from sauce_terms as t cross join lateral {{ phrase_spans('x.w', 't.phrase') }} as o)
            as n_sauce_terms
    from exceptions as x
)

select kind, phrase, 'kind null or blank' as problem
from seed
where coalesce(trim(kind), '') = ''

union all

select kind, phrase, 'phrase null or blank'
from seed
where coalesce(trim(phrase), '') = ''

union all

select kind, phrase, 'kind not one of the four'
from seed
where coalesce(trim(kind), '') <> '' and kind not in ('term', 'sauce_term', 'sauce_context', 'exception')

union all

select min(kind), phrase, 'phrase repeated'
from seed
where coalesce(trim(phrase), '') <> ''
group by phrase
having count(*) > 1

union all

select kind, phrase, 'phrase not lexicon-normalised'
from seed
where coalesce(trim(phrase), '') <> '' and phrase <> {{ lexicon_norm('phrase') }}

union all

select null, null, 'no term row'
where not exists (select 1 from terms)

union all

select s.kind, s.phrase, 'term not a gluten lexicon term or hidden form'
from seed as s
where s.kind = 'term'
  and coalesce(trim(s.phrase), '') <> ''
  and not exists (select 1 from gluten_lexicon as g where g.term = s.phrase)

union all

select s.kind, s.phrase, 'sauce_term not a soy lexicon term'
from seed as s
where s.kind = 'sauce_term'
  and coalesce(trim(s.phrase), '') <> ''
  and not exists (select 1 from soy_terms as g where g.term = s.phrase)

union all

select kind, phrase, 'exception without a term or sauce_term occurrence'
from exception_counts
where n_terms = 0 and n_sauce_terms = 0

union all

select kind, phrase, 'exception with two term occurrences'
from exception_counts
where n_terms > 1

union all

select kind, phrase, 'exception with two sauce_term occurrences'
from exception_counts
where n_sauce_terms > 1
