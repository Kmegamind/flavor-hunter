-- Draft expansion rule scopes and exceptions, and corrections of delivered relabel rows (issue #355; docs/features/
-- 11-data-model.md AC-11-55, AC-11-60 [safety], owner decisions 2026-12-27).
--
-- This migration only ADDS: three columns and two checks on raw.draft_expansion_rules (its key moves from
-- (trigger) to (trigger, scope)), and one raw table. It deletes no row and writes no value except the defaults of
-- the new columns on the existing rules (they become `item` rules with no exceptions and no tier, which is what they
-- were). raw.composition_draft_approvals (the owner's approvals) is untouched. Dietary statuses, allergens,
-- composition, flavour_grammar and hidden_ingredient_risks are untouched.
--
-- raw.draft_expansion_rules gains (AC-11-55, rules file version 1.1.0):
--   scope       `item` (the rule expands a draft grammar item that names the trigger; the default) or `description`
--               (the rule fires on the dish's description texts and appends to `tier`).
--   exceptions  phrases inside which an occurrence of the trigger is ignored (lexicon matching rule 3); default none.
--   tier        base | body | accent on `description` rules; null exactly on `item` rules (a table check).
-- The key becomes (trigger, scope): one trigger may be both an item rule and a description rule (`flour tortilla`).
--
-- raw.relabel_corrections (AC-11-60): corrections of delivered relabel rows, loaded by `flavor-pipeline load` from
-- data/seed/relabel_corrections.json (upsert by dish_id). One row per dish id: a corrected canonical_name and / or
-- variant_label, or merged_into (the row is dropped from staging; raw keeps every delivered row), with the reason and
-- the issue. stg_relabel__dishes applies them to dish ids the current relabel has; an entry for any other dish id is
-- skipped and listed by a warn-severity dbt test.
--
-- Like every raw table: no foreign keys, not exposed through the Supabase API, no grants to app roles.
-- Postgres 15 compatible.

------------------------------------------------------------------------------------------------------------------
-- raw.draft_expansion_rules: scope, exceptions, tier; key (trigger, scope)
alter table raw.draft_expansion_rules
    add column scope      text   not null default 'item',
    add column exceptions text[] not null default '{}'::text[],
    add column tier       text;

alter table raw.draft_expansion_rules
    drop constraint draft_expansion_rules_pkey,
    add constraint draft_expansion_rules_pkey primary key (trigger, scope),
    add constraint draft_expansion_rules_scope_check check (scope in ('item', 'description')),
    add constraint draft_expansion_rules_tier_check check (coalesce(
        (scope = 'item' and tier is null)
        or (scope = 'description' and tier is not null and tier in ('base', 'body', 'accent')),
        false)),
    add constraint draft_expansion_rules_exceptions_check check (array_position(exceptions, null) is null);

comment on table raw.draft_expansion_rules is
    'Expansion rules of the draft composition of relabel_pending dishes (#264, #355, AC-11-55): trigger, scope '
    '(item | description), adds, exceptions, tier (description rules only); key (trigger, scope); loaded from '
    'data/seed/draft_expansion_rules.json by flavor-pipeline load.';

------------------------------------------------------------------------------------------------------------------
-- raw.relabel_corrections
create table raw.relabel_corrections (
    dish_id         text primary key check (dish_id <> ''),
    canonical_name  text check (canonical_name <> ''),
    variant_label   text check (variant_label <> ''),
    merged_into     text check (merged_into <> ''),
    reason          text not null check (reason <> ''),
    issue           text not null check (issue <> ''),
    _loaded_at      timestamptz not null default now(),
    constraint relabel_corrections_sets_a_field
        check (num_nonnulls(canonical_name, variant_label, merged_into) > 0)
);
comment on table raw.relabel_corrections is
    'Corrections of delivered relabel rows (#355, AC-11-60): a corrected canonical_name or variant_label, or '
    'merged_into (the row leaves staging; raw keeps it); upserted from data/seed/relabel_corrections.json by '
    'flavor-pipeline load and applied in stg_relabel__dishes.';
