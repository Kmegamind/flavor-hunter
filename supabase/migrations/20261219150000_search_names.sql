-- Native dish names and search names (issue #175, AC-11-07, AC-08-21, AC-08-22, AC-01-10).
--
-- Raw tables, written by `flavor-pipeline run` / `stage` as staging CSVs and refilled by `flavor-pipeline load` in
-- the same transaction as the other raw tables (raw has no foreign keys; dbt tests the relationships):
--   raw.wd_native_altlabels  Wikidata alt labels in the dish's native language (CC0), same rules as
--                            raw.wd_native_labels (20261217150000_raw_match_candidates.sql)
--   raw.native_name_drafts   one-time LLM drafts of native names (flavor_pipeline/native_draft.py), present only
--                            after the human spot check passed
--   raw.search_name_forms    every non-English name as written plus its generated variants (simplified <->
--                            traditional Chinese, pinyin, Hepburn, Revised Romanization), with norm() keys
--
-- App catalog table public.dish_search_names <- marts.dish_search_names: every name a dish is found by in search.
-- Same columns, order and types as the mart (contract: pipeline/dbt/models/marts/README.md); copied by
-- `flavor-pipeline publish` after dish_aliases. Catalog-table rules as in 20261218140000_app_catalog_tables.sql:
-- `fh:catalog` comment, RLS with one select policy for authenticated, select for authenticated and service_role
-- only, writes only by the table owner (the pipeline).

-- ---------------------------------------------------------------- raw
create table raw.wd_native_altlabels (
    qid         text not null,
    source      text not null check (source = 'wikidata'),
    lang        text not null check (lang ~* '^[a-z]{2,3}(-[a-z0-9]+)*$' and lang !~* '^en($|-)'),
    native_name text not null check (native_name <> ''),
    licence     text not null,
    _loaded_at  timestamptz not null default now(),
    primary key (qid, lang, native_name)
);
comment on table raw.wd_native_altlabels is
    'Wikidata alt labels in the language family of an official language of the dish''s country (CC0), '
    'non-English, script matching the language (staging file wikidata_native_altlabels.csv).';

create table raw.native_name_drafts (
    dish_id        text primary key,
    source         text not null check (source = 'llm_draft'),
    -- BCP 47
    lang           text not null check (lang ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
    native_name    text not null check (native_name <> ''),
    model          text not null,
    prompt_version text not null,
    _loaded_at     timestamptz not null default now()
);
comment on table raw.native_name_drafts is
    'LLM-drafted native names for dishes without a Wikidata one; loaded only after a clean human spot check '
    '(staging file native_name_drafts.csv).';

create table raw.search_name_forms (
    name       text not null,
    -- the language as the source gives it: Wikimedia code, WorldCuisines language name, or BCP 47; null = none
    raw_lang   text,
    form       text not null,
    form_norm  text not null check (form_norm <> ''),
    -- BCP 47, null when unknown or when the script does not match the source's language
    lang       text check (lang ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
    kind       text not null check (kind in ('as_written', 'variant')),
    method     text not null check (method in (
                   'as_written', 'opencc_t2s', 'opencc_s2t', 'opencc_s2tw', 'opencc_s2hk', 'pinyin', 'hepburn',
                   'revised_romanization')),
    _loaded_at timestamptz not null default now(),
    unique nulls not distinct (name, raw_lang, form_norm),
    check ((kind = 'as_written') = (method = 'as_written'))
);
comment on table raw.search_name_forms is
    'Each non-English name as written plus its generated variants, with norm() keys (staging file '
    'search_name_forms.csv).';

-- ---------------------------------------------------------------- dish_search_names (marts.dish_search_names)
create table public.dish_search_names (
    dish_id   text not null references public.dishes (dish_id) on delete cascade deferrable initially deferred,
    -- as written, any script
    name      text not null check (name <> ''),
    -- flavor_pipeline.normalize.norm / the app's search norm()
    name_norm text not null check (name_norm <> ''),
    -- BCP 47
    lang      text check (lang ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
    kind      text not null check (kind in ('english', 'native', 'alias', 'variant')),
    source    text not null check (source in ('catalog', 'wikidata', 'worldcuisines', 'generated', 'llm_draft')),
    primary key (dish_id, name_norm),
    check ((kind = 'variant') = (source = 'generated'))
);
comment on table public.dish_search_names is
    'Every name a dish is found by in search: English name, native names, aliases and generated script variants, '
    'each with its normalised key and source. Loaded from marts.dish_search_names. fh:catalog';

create index dish_search_names_name_norm_idx on public.dish_search_names (name_norm);

alter table public.dish_search_names enable row level security;
create policy dish_search_names_select_signed_in on public.dish_search_names for select to authenticated using (true);
revoke all on public.dish_search_names from anon, authenticated, service_role;
grant select on public.dish_search_names to authenticated, service_role;
