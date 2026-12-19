-- The remembered Cook at home / Eat out choice on Today (issue #68, feature 02, AC-02-09).
--
-- profiles.today_mode is null until the user taps a segment; the screen then starts on the default by day and time
-- (Eat out on Saturday, Sunday and from 19:00, otherwise Cook at home). After the first tap it holds that choice and
-- the Today page starts on it in every later session. Written by PUT /api/today/mode (apps/web/src/server/today/
-- mode.ts) as the signed-in user; the existing profiles policies (own row only) cover it. Values match
-- today_sessions.mode. Start over resets it to null, so a fresh start gets the default again.
-- Postgres 15 compatible.

alter table public.profiles
    add column today_mode text check (today_mode is null or today_mode in ('cook', 'eat_out'));

comment on column public.profiles.today_mode is
    'Cook at home / Eat out segment the user last tapped on Today (AC-02-09); null = never chose, use the default.';

comment on table public.profiles is
    'One row per user: display name, onboarding progress, the My Taste badge and the remembered Today mode. '
    'fh:user_data reset=keep (Start over keeps the row and display_name, and resets onboarding_step to 1, '
    'onboarding_completed_at to null, my_taste_badge to false and today_mode to null).';
