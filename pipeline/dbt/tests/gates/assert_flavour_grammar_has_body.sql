{{ config(severity='error') }}
-- AC-11-08: every dish's flavour grammar is valid JSON (an object) with at least one body item, and every body
-- item names its ingredient. The body is what the dish is; without it, dietary checks and "why this pick"
-- explanations have nothing to read. A grammar that is not valid JSON makes this query error, which stops the
-- run as well.
-- AC-11-49 (#258): a `relabel_pending` dish (new after the relabel load) has no catalog grammar until #264 reviews
-- its composition, so it is exempt; its relabel grammar is display only, in flavour_grammar_relabel. Only
-- `relabel_pending` is exempt: every condition below still applies, unchanged, to every other row (a null source too).
select dish_id, flavour_grammar::text as flavour_grammar
from {{ ref('dim_dish') }}
where source is distinct from 'relabel_pending'
  and (
   flavour_grammar is null
   or jsonb_typeof(flavour_grammar::jsonb) <> 'object'
   or jsonb_typeof(flavour_grammar::jsonb -> 'body') is distinct from 'array'
   or jsonb_array_length(case when jsonb_typeof(flavour_grammar::jsonb -> 'body') = 'array'
                              then flavour_grammar::jsonb -> 'body' else '[]'::jsonb end) = 0
   or exists (
       select 1
       from jsonb_array_elements(case when jsonb_typeof(flavour_grammar::jsonb -> 'body') = 'array'
                                      then flavour_grammar::jsonb -> 'body' else '[]'::jsonb end) as e (item)
       where jsonb_typeof(e.item -> 'ingredient') is distinct from 'string'
          or trim(e.item ->> 'ingredient') = ''))
