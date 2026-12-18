-- Local development and CI only. The Supabase CLI runs this file after the migrations on
-- `supabase start` (first start) and `supabase db reset`. It is never applied to the real project:
-- `flavor-pipeline migrate` reads only supabase/migrations/, and we never run `supabase db push --include-seed`.
--
-- Two test users for auth and row-level-security tests. Emails use the reserved .test domain (no real
-- people); the passwords are public on purpose and only work against the local stack.
-- Keep in sync with apps/web/src/server/supabase/local-stack.test.ts.
--
--   user A  00000000-0000-4000-a000-00000000000a  user-a@flavor-hunter.test  local-test-user-a
--   user B  00000000-0000-4000-a000-00000000000b  user-b@flavor-hunter.test  local-test-user-b

insert into auth.users (
    instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
    confirmation_token, recovery_token, email_change_token_new, email_change,
    email_change_token_current, phone_change, phone_change_token, reauthentication_token
)
select
    '00000000-0000-0000-0000-000000000000', u.id, 'authenticated', 'authenticated', u.email,
    extensions.crypt(u.password, extensions.gen_salt('bf')), now(),
    '{"provider": "email", "providers": ["email"]}', jsonb_build_object('display_name', u.display_name),
    now(), now(),
    '', '', '', '', '', '', '', ''
from (values
    ('00000000-0000-4000-a000-00000000000a'::uuid, 'user-a@flavor-hunter.test', 'local-test-user-a', 'Test User A'),
    ('00000000-0000-4000-a000-00000000000b'::uuid, 'user-b@flavor-hunter.test', 'local-test-user-b', 'Test User B')
) as u (id, email, password, display_name)
on conflict (id) do nothing;

-- Email sign-in also needs an identity row per user.
insert into auth.identities (provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
select
    u.id::text, u.id,
    jsonb_build_object('sub', u.id::text, 'email', u.email, 'email_verified', true),
    'email', now(), now(), now()
from auth.users as u
where u.id in ('00000000-0000-4000-a000-00000000000a', '00000000-0000-4000-a000-00000000000b')
on conflict (provider_id, provider) do nothing;
