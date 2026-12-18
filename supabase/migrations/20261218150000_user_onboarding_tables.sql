-- Onboarding, profile and signal tables (issue #32; features 01, 04, 05, 07, 08).
--
--   user_homes               where home is (01 step 1), in the user's order
--   user_favourites          the three favourite dishes (01 step 2): a catalog dish or the user's own custom dish
--   user_rules               the 13 dietary rules (01 step 3, 07), one boolean each
--   user_skip_terms          typed ingredients to skip (01 step 3, 07)
--   user_heat                heat level 0-4 and numbing 0-2 (01 step 4, 07), and when the heat level last changed
--   custom_dishes            a user's AI-looked-up favourite (08): a taste signal only, never recommended (AC-07-20)
--   taste_profile_snapshots  profile snapshots (05 bands, "Changed", the profile behind shown picks)
--   user_signals             taste signals (04 engine), never deleted by the app: undo sets undone_at
--
-- Every table follows the five user-table rules in 20261218090100_profiles.sql. Every one is cleared by Start over
-- (AC-09-12: onboarding answers, rules, skips, heat, signals, profile snapshots), so each is `reset=delete`, and
-- every one is deleted with the account through the auth.users cascade (AC-09-14).
--
-- Dish ids are text and point at the catalog (`dim_dish.dish_id`, loaded by the pipeline) without a foreign key:
-- the catalog is reloaded as a whole by the pipeline, and a user's history must survive a reload. Place codes are
-- ISO 3166-1 alpha-2 codes (`dim_place.code`), for the same reason without a foreign key.

-- Dish ids are only checked for shape (`EA-JP-044/ref`, `SEA-MCL-019/ref`: letters, digits, `/ _ . -`, at most 64).

------------------------------------------------------------------------------------------------------------------
-- user_homes
create table public.user_homes (
    user_id    uuid not null references auth.users (id) on delete cascade,
    -- ISO 3166-1 alpha-2, upper case (dim_place.code)
    place_code text not null check (place_code ~ '^[A-Z]{2}$'),
    -- 1 = first home the user picked; order is kept for display and region priors
    position   smallint not null check (position >= 1),
    created_at timestamptz not null default now(),
    primary key (user_id, place_code),
    -- deferred, so a reorder in one statement can swap positions
    constraint user_homes_position_key unique (user_id, position) deferrable initially deferred
);
comment on table public.user_homes is
    'Where home is (onboarding step 1, My Taste), one row per place, in the user''s order. '
    'fh:user_data reset=delete (Start over deletes the rows).';

------------------------------------------------------------------------------------------------------------------
-- custom_dishes (before user_favourites, which references it)
create table public.custom_dishes (
    id               uuid primary key default gen_random_uuid(),
    user_id          uuid not null references auth.users (id) on delete cascade,
    name             text not null check (char_length(btrim(name)) between 1 and 120),
    native_name      text check (native_name is null or char_length(btrim(native_name)) between 1 and 120),
    -- BCP 47 language tag of native_name, e.g. `ja`, `zh-Hant`
    native_language  text check (native_language is null or native_language ~ '^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
    country_code     text check (country_code is null or country_code ~ '^[A-Z]{2}$'),
    description      text check (description is null or char_length(description) <= 400),
    -- {"base": [...], "body": [...], "accent": [...]} in the engine's FlavourGrammar shape
    flavour_grammar  jsonb not null check (
        jsonb_typeof(flavour_grammar) = 'object'
        and jsonb_typeof(flavour_grammar -> 'base') = 'array'
        and jsonb_typeof(flavour_grammar -> 'body') = 'array'
        and jsonb_typeof(flavour_grammar -> 'accent') = 'array'
    ),
    -- the 17-dimension estimate, {"sweet": 0.4, ...}, every value 0-1 (checked by the repository)
    flavour          jsonb not null check (jsonb_typeof(flavour) = 'object'),
    -- where the record came from; only the AI lookup (08) creates custom dishes. All 13 dietary statuses of a
    -- custom dish are `unknown` by definition, so none are stored and none can be set to anything else.
    source           text not null default 'llm_lookup' check (source = 'llm_lookup'),
    created_at       timestamptz not null default now(),
    -- target of user_favourites' composite foreign key: a favourite can only point at its owner's custom dish
    constraint custom_dishes_user_id_id_key unique (user_id, id)
);
comment on table public.custom_dishes is
    'A user''s AI-looked-up favourite (08, AC-08-08): visible to its owner only, a taste signal only, never '
    'recommended (AC-07-20); every dietary status is unknown. '
    'fh:user_data reset=delete (Start over deletes the rows with the favourites that use them).';

------------------------------------------------------------------------------------------------------------------
-- user_favourites
create table public.user_favourites (
    user_id        uuid not null references auth.users (id) on delete cascade,
    -- 1-3 (AC-01-15: exactly three favourites)
    position       smallint not null check (position between 1 and 3),
    -- exactly one of dish_id (catalog) and custom_dish_id (the user's own custom dish) is set
    dish_id        text check (dish_id is null or dish_id ~ '^[A-Za-z0-9][A-Za-z0-9/_.-]{0,63}$'),
    custom_dish_id uuid,
    created_at     timestamptz not null default now(),
    primary key (user_id, position),
    constraint user_favourites_one_dish check ((dish_id is null) <> (custom_dish_id is null)),
    -- the same dish twice is one favourite; deferred so a reorder can swap positions in one statement
    constraint user_favourites_dish_key unique (user_id, dish_id) deferrable initially deferred,
    constraint user_favourites_custom_dish_key unique (user_id, custom_dish_id) deferrable initially deferred,
    -- a favourite can only use the same user's custom dish; deleting the custom dish deletes the favourite
    constraint user_favourites_custom_dish_fkey foreign key (user_id, custom_dish_id)
        references public.custom_dishes (user_id, id) on delete cascade
);
comment on table public.user_favourites is
    'The three favourite dishes from onboarding step 2 (catalog or custom), applied as strong positives. '
    'fh:user_data reset=delete (Start over deletes the rows).';

------------------------------------------------------------------------------------------------------------------
-- user_rules
-- Column names are the rule names of the engine's DIETARY_RULES and stg_catalog__dietary. Exactly the selected
-- rules are true; no rule implies another (AC-01-18).
create table public.user_rules (
    user_id        uuid primary key references auth.users (id) on delete cascade,
    vegetarian     boolean not null default false,
    vegan          boolean not null default false,
    halal          boolean not null default false,
    pork_free      boolean not null default false,
    dairy_free     boolean not null default false,
    egg_free       boolean not null default false,
    fish_free      boolean not null default false,
    shellfish_free boolean not null default false,
    tree_nut_free  boolean not null default false,
    peanut_free    boolean not null default false,
    gluten_free    boolean not null default false,
    soy_free       boolean not null default false,
    sesame_free    boolean not null default false,
    updated_at     timestamptz not null default now()
);
comment on table public.user_rules is
    'The 13 dietary rules (07), one boolean each; never broken by any surface. A user with no row has no rules. '
    'fh:user_data reset=delete (Start over deletes the row).';

------------------------------------------------------------------------------------------------------------------
-- user_skip_terms
create table public.user_skip_terms (
    user_id    uuid not null references auth.users (id) on delete cascade,
    -- stored normalised: trimmed, single spaces, lower case (matching against the lexicon is case-insensitive)
    term       text not null check (
        char_length(term) between 1 and 60
        and term = lower(term)
        and term = btrim(term)
        and term !~ '\s{2,}'
    ),
    created_at timestamptz not null default now(),
    primary key (user_id, term)
);
comment on table public.user_skip_terms is
    'Ingredients the user skips (07, AC-07-12), one row per term. '
    'fh:user_data reset=delete (Start over deletes the rows).';

------------------------------------------------------------------------------------------------------------------
-- user_heat
create table public.user_heat (
    user_id         uuid primary key references auth.users (id) on delete cascade,
    -- index into HEAT_LEVELS: 0 Not spicy, 1 Mild, 2 Medium (onboarding default), 3 Hot, 4 Extra hot
    level           smallint not null default 2 check (level between 0 and 4),
    -- index into NUMBING_SETTINGS: 0 No numbing, 1 A little (onboarding default), 2 Bring the tingle
    numbing         smallint not null default 1 check (numbing between 0 and 2),
    -- when the heat level last changed (ProfileInput.heatChangedAt, issue 148): chili-heat chips created before
    -- it are not replayed. Null until the level is changed after the first save. Set by the trigger below.
    heat_changed_at timestamptz,
    updated_at      timestamptz not null default now()
);
comment on table public.user_heat is
    'Heat level and numbing (07, AC-07-10, AC-07-11), and when the heat level last changed. '
    'fh:user_data reset=delete (Start over deletes the row).';

-- Keeps heat_changed_at honest: every update that changes the level stamps it, whatever the caller sends, and an
-- update that leaves the level alone keeps the old stamp. Runs for upserts too (ON CONFLICT DO UPDATE).
create function public.user_heat_stamp_change() returns trigger
    language plpgsql
    set search_path = ''
as $$
begin
    if new.level is distinct from old.level then
        new.heat_changed_at := now();
    else
        new.heat_changed_at := old.heat_changed_at;
    end if;
    new.updated_at := now();
    return new;
end;
$$;
revoke all on function public.user_heat_stamp_change() from public, anon, authenticated;

create trigger user_heat_stamp_change
    before update on public.user_heat
    for each row execute function public.user_heat_stamp_change();

------------------------------------------------------------------------------------------------------------------
-- taste_profile_snapshots
create table public.taste_profile_snapshots (
    id             uuid primary key default gen_random_uuid(),
    user_id        uuid not null references auth.users (id) on delete cascade,
    -- engine_config version the snapshot was built with (ProfileSnapshot.engineVersion)
    engine_version text not null check (char_length(engine_version) between 1 and 128),
    -- what produced it: onboarding (AC-01-21), a finished swipe batch (03), a refresh of Today's picks (02),
    -- or feedback (04)
    trigger        text not null check (trigger in ('onboarding', 'swipe', 'refresh', 'feedback')),
    -- the engine's ProfileSnapshot as JSON (per dimension: low, high, sweet spot, confidence, weight)
    snapshot       jsonb not null check (jsonb_typeof(snapshot) = 'object'),
    created_at     timestamptz not null default now()
);
comment on table public.taste_profile_snapshots is
    'Taste profile snapshots (05 bands and "Changed", the profile behind shown picks). '
    'fh:user_data reset=delete (Start over deletes the rows).';

-- My Taste reads the latest two (the current bands and the previous one for "Changed").
create index taste_profile_snapshots_user_created_idx on public.taste_profile_snapshots (user_id, created_at desc);

------------------------------------------------------------------------------------------------------------------
-- user_signals
create table public.user_signals (
    id         uuid primary key default gen_random_uuid(),
    user_id    uuid not null references auth.users (id) on delete cascade,
    -- the engine's SIGNAL_KINDS (04, "Engine")
    kind       text not null check (kind in ('positive', 'neutral', 'negative', 'too_much', 'too_little')),
    -- catalog dish id; signals come from Today, Swipe and feedback, which only show catalog dishes
    dish_id    text not null check (dish_id ~ '^[A-Za-z0-9][A-Za-z0-9/_.-]{0,63}$'),
    -- one of the 17 flavour dimensions; set exactly for too_much / too_little (a reason chip scoped to it)
    dimension  text check (dimension in (
        'sweet', 'salty', 'sour_citrus', 'sour_ferment', 'umami', 'richness', 'chili_heat', 'warm_earthy_spice',
        'herbaceous_green', 'allium_pungent', 'hardness', 'elasticity', 'fracturability', 'adhesiveness_viscosity',
        'serving_temp', 'funky_ferment', 'bitter'
    )),
    -- the engine's SIGNAL_SOURCES
    source     text not null check (source in ('feedback', 'card', 'swipe')),
    created_at timestamptz not null default now(),
    -- set by undo (PRD rule 4); null while the signal stands. The replay skips undone signals.
    undone_at  timestamptz check (undone_at is null or undone_at >= created_at),
    constraint user_signals_dimension_scope check ((kind in ('too_much', 'too_little')) = (dimension is not null))
);
comment on table public.user_signals is
    'Taste signals (04 engine) behind the profile and the ledger; Not for me is a negative signal (AC-07-13). '
    'The app never edits a signal except to undo it (undone_at). '
    'fh:user_data reset=delete (Start over deletes the rows).';

-- Undo is stamped by the database clock, not the caller's (a server clock behind the database's would otherwise
-- write an undone_at before created_at), and the first undo wins: undoing again keeps the original time.
create function public.user_signals_stamp_undo() returns trigger
    language plpgsql
    set search_path = ''
as $$
begin
    if new.undone_at is not null then
        new.undone_at := coalesce(old.undone_at, now());
    end if;
    return new;
end;
$$;
revoke all on function public.user_signals_stamp_undo() from public, anon, authenticated;

create trigger user_signals_stamp_undo
    before update of undone_at on public.user_signals
    for each row execute function public.user_signals_stamp_undo();

-- The ledger and the profile replay read a user's signals newest first or in order.
create index user_signals_user_created_idx on public.user_signals (user_id, created_at desc);

------------------------------------------------------------------------------------------------------------------
-- Row level security: one policy per command, own rows only (rules 2 and 3 in 20261218090100_profiles.sql).
do $$
declare
    t text;
begin
    foreach t in array array[
        'user_homes', 'custom_dishes', 'user_favourites', 'user_rules', 'user_skip_terms', 'user_heat',
        'taste_profile_snapshots', 'user_signals'
    ] loop
        execute format('alter table public.%I enable row level security', t);
        execute format(
            'create policy %I on public.%I for select to authenticated using ((select auth.uid()) = user_id)',
            t || '_select_own', t);
        execute format(
            'create policy %I on public.%I for insert to authenticated with check ((select auth.uid()) = user_id)',
            t || '_insert_own', t);
        execute format(
            'create policy %I on public.%I for update to authenticated '
            'using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id)',
            t || '_update_own', t);
        execute format(
            'create policy %I on public.%I for delete to authenticated using ((select auth.uid()) = user_id)',
            t || '_delete_own', t);
        execute format('revoke all on public.%I from anon, authenticated', t);
    end loop;
end;
$$;

grant select, insert, update, delete on
    public.user_homes, public.custom_dishes, public.user_favourites, public.user_rules, public.user_skip_terms,
    public.user_heat, public.taste_profile_snapshots
    to authenticated;

-- Signals are append-only for the app: the only change is undo, so authenticated may update undone_at alone.
grant select, insert, delete on public.user_signals to authenticated;
grant update (undone_at) on public.user_signals to authenticated;
