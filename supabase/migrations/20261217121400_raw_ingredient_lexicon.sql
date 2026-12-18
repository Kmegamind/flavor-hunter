-- Ingredient lexicon (data/seed/ingredient_lexicon.json), flattened: one row per term.
-- `flavor-pipeline load` truncates and refills it in the same transaction as the other raw tables, and checks
-- the row count against the file. dbt reads it as a source (rule matching, numbing level, skip synonyms).

create table raw.ingredient_lexicon (
    lexicon_version text not null check (lexicon_version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
    -- term / hidden_form: definite match; may_contain: "check the label", never evidence of compatible;
    -- exception: phrase in which one of the rule's terms does not count; skip_synonym: key = canonical skip term;
    -- numbing_term: key = 'numbing'
    kind            text not null
        check (kind in ('term', 'hidden_form', 'may_contain', 'exception', 'skip_synonym', 'numbing_term')),
    key             text not null,
    term            text not null check (term ~ '^[a-z0-9]+( [a-z0-9]+)*$'),
    source          text not null,
    _loaded_at      timestamptz not null default now(),
    primary key (kind, key, term),
    check (kind not in ('term', 'hidden_form', 'may_contain', 'exception') or key in
        ('veg', 'vegan', 'gluten', 'dairy', 'peanut', 'treenut', 'sesame', 'fish', 'pork', 'halal',
         'shellfish', 'egg', 'soy')),
    check (kind <> 'numbing_term' or key = 'numbing')
);
comment on table raw.ingredient_lexicon is
    'Ingredient lexicon from data/seed/ingredient_lexicon.json: rule terms, hidden forms, may-contain terms, '
    'exceptions, skip synonyms and numbing terms. Matching rules: the file''s `matching` field.';
