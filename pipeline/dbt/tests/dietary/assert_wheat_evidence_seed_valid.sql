{{ config(severity='error') }}
-- AC-11-80 (#327) [safety]: the wheat evidence list, the dbt seed `wheat_evidence` (data/seed/dietary/
-- wheat_evidence.csv: kind, phrase, note), is well formed. One row per problem:
--   a null or blank kind or phrase (allowed null rate 0); a kind other than `term` or `exception`; a repeated phrase;
--   a phrase that is not equal to its own lexicon normalisation (macro lexicon_norm, matching rule 1); no `term` row;
--   a `term` that is not a `term` of the lexicon's `gluten` rule in raw.ingredient_lexicon (so the AC-11-09 gate sees
--   what this evidence sees); an `exception` that does not contain exactly one `term` occurrence (matching rule 2,
--   macro phrase_spans). Select only; Postgres 15 compatible. pipeline/tests/test_wheat_evidence.py breaks a copy
--   once per problem and reads the `problem` column.
with seed as (
    select kind, phrase
    from {{ ref('wheat_evidence') }}
),

terms as (
    select phrase
    from seed
    where kind = 'term' and coalesce(trim(phrase), '') <> ''
),

gluten_terms as (
    select term
    from {{ source('raw', 'ingredient_lexicon') }}
    where key = 'gluten' and kind = 'term'
),

exceptions as (
    select kind, phrase, string_to_array({{ lexicon_norm('phrase') }}, ' ') as w
    from seed
    where kind = 'exception' and coalesce(trim(phrase), '') <> ''
)

select kind, phrase, 'kind null or blank' as problem
from seed
where coalesce(trim(kind), '') = ''

union all

select kind, phrase, 'phrase null or blank'
from seed
where coalesce(trim(phrase), '') = ''

union all

select kind, phrase, 'kind not term or exception'
from seed
where coalesce(trim(kind), '') <> '' and kind not in ('term', 'exception')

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

select s.kind, s.phrase, 'term not a gluten lexicon term'
from seed as s
where s.kind = 'term'
  and coalesce(trim(s.phrase), '') <> ''
  and not exists (select 1 from gluten_terms as g where g.term = s.phrase)

union all

select x.kind, x.phrase, 'exception without exactly one term occurrence'
from exceptions as x
where (
    select count(*)
    from terms as t
    cross join lateral {{ phrase_spans('x.w', 't.phrase') }} as o
) <> 1
