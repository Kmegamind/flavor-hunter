-- External dish matching (issue #15): candidate pairs between our catalog and Wikidata (primary reference) /
-- WorldCuisines (secondary), and Wikidata native-language labels. Written by `flavor-pipeline run` / `stage`
-- (flavor_pipeline/match/) as staging CSVs; `flavor-pipeline load` truncates and refills these tables in the same
-- transaction as the other raw tables. dbt builds int_dish_external_matches and int_dish_native_name_candidates.
-- Matches are candidates only: they never change a catalog value (AC-11-06).

create table raw.external_match_candidates (
    matcher_version      text not null,
    source               text not null check (source in ('wikidata', 'worldcuisines')),
    dish_id              text not null,
    -- Wikidata QID, or the WorldCuisines row_idx as text
    external_id          text not null,
    external_name        text not null,
    tier                 text not null
        check (tier in ('exact', 'alias', 'fuzzy_high', 'fuzzy_review', 'related_contains')),
    tier_rank            smallint not null check (tier_rank between 1 and 5),
    -- only exact, alias and fuzzy_high count as a match; fuzzy_review and related_contains never do
    is_counted           boolean not null,
    score                numeric not null check (score between 0 and 100),
    via                  text not null,
    country_agree        text not null check (country_agree in ('same_country', 'global', 'unknown', 'different')),
    is_best_for_dish     boolean not null,
    is_best_for_external boolean not null,
    _loaded_at           timestamptz not null default now(),
    primary key (source, dish_id, external_id),
    check (is_counted = (tier in ('exact', 'alias', 'fuzzy_high'))),
    check (tier_rank = array_position(
        array['exact', 'alias', 'fuzzy_high', 'fuzzy_review', 'related_contains'], tier))
);
comment on table raw.external_match_candidates is
    'Candidate pairs dish x external dish with their strongest tier (staging file external_match_candidates.csv). '
    'Names and countries only: no WorldCuisines description text.';

create table raw.wd_native_labels (
    qid         text not null,
    source      text not null check (source = 'wikidata'),
    -- Wikimedia language code (P424), e.g. zh, ja, jv, sr-ec
    lang        text not null check (lang ~* '^[a-z]{2,3}(-[a-z0-9]+)*$' and lang !~* '^en($|-)'),
    native_name text not null check (native_name <> ''),
    licence     text not null,
    _loaded_at  timestamptz not null default now(),
    primary key (qid, lang, native_name)
);
comment on table raw.wd_native_labels is
    'Wikidata labels in an official language of the dish''s country (CC0), non-English and different from the '
    'English label (staging file wikidata_native_labels.csv).';
