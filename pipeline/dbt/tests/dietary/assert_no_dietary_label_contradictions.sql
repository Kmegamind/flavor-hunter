{{ config(severity='error') }}
-- #128 [safety]: `dbt build` fails when a catalog dietary label contradicts the dish's own required ingredients
-- or a definition. A contradicting label can serve a user a dish they must not eat, so it is fixed in
-- data/seed/catalog/dishes.csv (new label_version), never waved through.
--   label_vs_ingredient    labelled compatible, but a required grammar ingredient matches the rule's lexicon
--   implied_vs_ingredient  a compatible label implies this rule (e.g. legacy fish-free => shellfish-free), but a
--                          required ingredient breaks it, so the implying label is wrong
--   implied_vs_label       a compatible label implies this rule, but the catalog labels it otherwise
-- `implied_blocked` is not a contradiction (an optional / may-contain match keeps the status unknown): it stays
-- in int_dietary_contradictions for review only.
select dish_id, canonical_name, rule, kind, labelled_status, detail
from {{ ref('int_dietary_contradictions') }}
where kind in ('label_vs_ingredient', 'implied_vs_ingredient', 'implied_vs_label')
