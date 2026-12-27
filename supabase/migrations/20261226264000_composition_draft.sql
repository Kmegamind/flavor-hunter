-- Draft composition spot check and country codes of the new relabel rows (issue #264; docs/features/11-data-model.md
-- AC-11-55, AC-11-56 [safety]).
--
-- This migration only ADDS: two raw tables and one column on public.dishes. It deletes no row and rewrites no
-- value; dietary statuses, allergens, composition, flavour_grammar and hidden_ingredient_risks are untouched.
--
-- raw.composition_draft_approvals: the owner's passed spot check of the draft composition (AC-11-56). Written only by
-- `flavor-pipeline load` from the staging file composition_draft_approvals.csv, which the spot-check gate
-- (flavor_pipeline/composition_draft.py) writes in `flavor-pipeline run` / `stage`: one row per relabel_pending dish
-- whose draft has a known structure and a country, and only when the sheet is complete, unchanged and has zero
-- `wrong` rows; otherwise the file is empty. dbt switches a dish to `source = catalog` only while its approval's
-- label_version and draft_sha256 still equal its current draft (stg_catalog__dishes), and every other approval of
-- the same sheet (sheet_sha256) still matches too. Append-only: every `load` upserts the staging rows by dish_id
-- and never deletes a row, so a run without the approvals file keeps the earlier approvals.
--
-- raw.relabel_country_codes: the research side file country_codes_v24_new.csv (AC-11-56), written only by
-- `flavor-pipeline load-country-codes` after its sha256 matched the delivery's manifest. Kept across runs and upserted
-- by dish_id; a blank code is stored as null and is allowed only with country_source `shared`. dbt reads it after a
-- reviewed dish-origins row and a non-blank catalog code, and before the loader's rule (stg_catalog__dishes).
--
-- Like every raw table: no foreign keys, not exposed through the Supabase API, no grants to app roles.
--
-- public.dishes (<- marts.dim_dish) gains, at the end and in the mart's order (contract:
-- pipeline/dbt/models/marts/README.md):
--   country_source  how country_code was set (catalog staging rule, `dish_origins`, `concept`, `region`, or the side
--                   file's `concept`, `version`, `curated`, `subregion`, `shared`); null when the dish has no code and
--                   no side-file row. Display and audit only: no dietary model reads it.
-- Postgres 15 compatible.

------------------------------------------------------------------------------------------------------------------
-- raw.composition_draft_approvals
create table raw.composition_draft_approvals (
    dish_id        text primary key check (dish_id <> ''),
    label_version  text not null check (label_version <> ''),
    draft_sha256   text not null check (draft_sha256 ~ '^[0-9a-f]{64}$'),
    sheet_sha256   text not null check (sheet_sha256 ~ '^[0-9a-f]{64}$'),
    approved_at    timestamptz not null,
    _loaded_at     timestamptz not null default now()
);
comment on table raw.composition_draft_approvals is
    'Spot-check approvals of the draft composition of relabel_pending dishes (#264, AC-11-56); loaded from '
    'composition_draft_approvals.csv by flavor-pipeline load.';

------------------------------------------------------------------------------------------------------------------
-- raw.relabel_country_codes
create table raw.relabel_country_codes (
    dish_id         text primary key check (dish_id <> ''),
    country_code    text check (country_code <> ''),
    country_source  text not null constraint relabel_country_codes_source_check
                    check (country_source in ('concept', 'version', 'curated', 'subregion', 'shared')),
    note            text,
    _loaded_at      timestamptz not null default now(),
    constraint relabel_country_codes_blank_only_shared
        check (country_code is not null or country_source = 'shared')
);
comment on table raw.relabel_country_codes is
    'Country codes of the relabel rows from the research side file (#264, AC-11-56), upserted by '
    'flavor-pipeline load-country-codes.';

------------------------------------------------------------------------------------------------------------------
-- public.dishes: how the country code was set
alter table public.dishes add column country_source text;
