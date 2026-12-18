-- Create the profiles row when an account is created (issue #36, feature 09, AC-09-03).
--
-- Every new auth.users row (first Google sign-in or first email link) gets a public.profiles row with onboarding not
-- started, so the app can always route on profiles.onboarding_completed_at and later features only update the row.
--
-- The function runs as its owner (security definer) because the signing-up user has no session yet; it touches only
-- the new row, uses an empty search_path with fully qualified names, and nobody may call it directly.
-- On plain Postgres (CI pipeline job, Postgres.app) auth.users is the stand-in from
-- 20261218090000_auth_stub_for_plain_postgres.sql, so this migration applies there too.

create function public.handle_new_auth_user()
    returns trigger
    language plpgsql
    security definer
    set search_path = ''
as $$
begin
    insert into public.profiles (user_id)
    values (new.id)
    on conflict (user_id) do nothing;
    return new;
end;
$$;

comment on function public.handle_new_auth_user() is
    'Trigger on auth.users: creates the user''s public.profiles row at sign-up (issue #36).';

revoke all on function public.handle_new_auth_user() from public, anon, authenticated;

create trigger on_auth_user_created_profile
    after insert on auth.users
    for each row execute function public.handle_new_auth_user();
