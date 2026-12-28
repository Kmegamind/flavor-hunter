# 09 · Account and privacy

| | |
|---|---|
| Status | Build in v1 |
| Source | PRD §4 (anti-goals), §7 (Privacy, Secrets), master plan §3 (Supabase Auth, RLS); prototype screens [cover](../design/reference/light/cover.png), [settings](../design/reference/light/mytaste-settings.png), [start over](../design/reference/light/mytaste-start-over-confirm.png); audit rows O1, K11, K12 |
| Depends on | Supabase Auth and Postgres (RLS); every feature that stores user data (01–08, 10) |

## Summary

v1 replaces the prototype's local storage with real accounts so that the owner and friends can use the app on any
device and their data can feed the model evaluation. Users sign in with Google, and with email (magic link) where email sign-in is on (AC-09-18: on by default everywhere, production included; off only when the switch is set to `off`). Every user table
has Row Level Security: a user can read and change only their own rows. Users can start over (reset their taste) or
delete their account, which deletes all their data. A short privacy page says what is stored and why.

## User stories

1. As a new user, I want to sign up with Google or my email in under a minute, so that I can start without creating another password.
2. As a user with two devices, I want my taste, rules, lists and Passport on both, so that the app knows me wherever I open it.
3. As a user who shares a dish or my identity card, I want nothing private (email, rules, allergies) to leak, so that sharing is safe.
4. As a user whose taste has changed a lot, I want to start over without losing my account, so that the app relearns me.
5. As a user who leaves, I want to delete my account and all my data in the app, so that nothing about me stays behind.

## Acceptance criteria

**Sign up and sign in**

- AC-09-01 (email button made conditional 2026-12-28, owner decision, polish A2): Given a signed-out visitor, then the welcome screen shows the app name, the one-line promise ("Find what to eat tonight, picked for you.") and "Continue with Google", plus "Continue with email" only when email sign-in is on (AC-09-18). Old text: "and two buttons: "Continue with Google" and "Continue with email"".
- AC-09-02 (applies while email sign-in is on, AC-09-18): Given "Continue with email", when the user submits a valid address, then a sign-in link is sent and the screen says "Check your inbox for a sign-in link."; an invalid address shows an inline error; the link expires after 1 hour.
- AC-09-03: Given Google sign-in succeeds, or the email link is opened, then the user lands in onboarding (01) if not completed, otherwise on Today.
- AC-09-04: Given sign-in fails (cancelled, expired link, network), then the welcome screen shows a plain message ("That link has expired. Send a new one.") and the user can retry.
- AC-09-05: Given a signed-in user on a second device, then all their data (onboarding answers, rules, profile, My dishes lists, Passport, batch in progress) is the same as on the first device.
- AC-09-06: Given Settings → Account, then it shows the sign-in email and method and a "Sign out" button; after sign-out, no user data remains readable in the browser (local caches cleared).
- AC-09-18 (added 2026-12-28, owner decision, polish A2; revised 2026-12-28, owner decision: keep email sign-in at launch while email delivery is fixed): Email sign-in is switched by the public build variable `NEXT_PUBLIC_EMAIL_SIGN_IN` (names in `.env.example`). Given it is exactly `off`, then email sign-in is off; given it is `on`, unset or any other value, then email sign-in is on in every environment, the production deployment included (`VERCEL_ENV` plays no part). The switch stays so the owner can turn email sign-in off later with one variable and a redeploy. Old text: "given it is unset or any other value, then it is off on the production deployment (`VERCEL_ENV` = `production`) and on everywhere else (local, CI, tests, preview deployments), so local and test runs keep email sign-in as before". Given email sign-in is off, then the welcome screen draws no "Continue with email" button (no hidden or disabled copy in the page) and a visit to the email sign-in page (`/welcome/email`) redirects to the welcome screen (`/welcome`) (coordinator default 2026-12-28: old or bookmarked email links land somewhere useful); Google sign-in (AC-09-03), sign-in errors (AC-09-04) and an email link already sent are unaffected.

**Data protection**

- AC-09-07: Given any table holding user data, then RLS is enabled with policies limiting select/insert/update/delete to `auth.uid() = user_id`; a migration test fails if a user table lacks RLS. **[privacy]**
- AC-09-08: Given two test users A and B, then an automated test proves A cannot read, change or delete any of B's rows through the API, for every user table. **[privacy]**
- AC-09-09: Given server code, then the Supabase service-role key and LLM keys are used only in server routes, never shipped to the client; `.env*` files with secrets are git-ignored and a secret scan runs in CI. **[privacy]**
- AC-09-10: Given shared content (dish share, identity card share), then it contains no email, rules, allergies or user id. **[privacy]**

**Start over**

- AC-09-11: Given Settings → Start over, then a confirmation dialog says "Start over? This clears your taste, rules, lists and Passport. Your account stays." with a destructive "Start over" and "Cancel".
- AC-09-12 (version choices added 2026-12-26, coordinator default, #282): Given confirmation, then onboarding answers, rules, skips, heat, signals, version choices (`user_version_choices`, 11 AC-11-54), swipe batches, profile snapshots, My dishes lists, meal logs, stamps, feedback and cached reasons/recipes for that user are deleted, and the user lands on onboarding step 1; the account and display name stay. (Q19)

**Delete account**

- AC-09-13: Given Settings → Delete account, then a confirmation dialog explains "This permanently deletes your account and everything in it. This can't be undone." and requires a second tap on "Delete account".
- AC-09-14: Given confirmation, then the auth user and every row keyed to that user in every table (including `app_events`, `ai_calls`, `reason_reports`, `custom_dishes`) are deleted in one server operation; the user is signed out and sees the welcome screen with "Your account was deleted." **[privacy]**
- AC-09-15: Given deletion partly fails, then the operation is retried server-side and the user is told "We couldn't finish deleting your account. We'll keep trying." — the account cannot be used meanwhile; the owner is alerted through the server log.

**Privacy page**

- AC-09-16: Given the welcome screen and Settings, then a "Privacy" link opens a page that states: what is stored (sign-in email, answers, rules, actions in the app), why (picks and improving the model), that dish facts and taste answers (never email or name) are sent to the AI provider to write reasons and recipes, that anonymised action data may be used for the model study (11), and how to delete everything.
- AC-09-17: Given analysis exports for the model study (11), then they contain a random study id instead of user id and email, and no free text written by the user.

## Out of scope (v1)

- Password sign-in, Apple sign-in, phone sign-in; guest mode without an account (Q20).
- Data export (download my data); email change; account merging.
- Public profiles, friends lists, social features (groups come in 10, next round).
- Cookie banner and analytics vendors: v1 uses its own `app_events` table only, no third-party tracking.

## Data dependencies

- Supabase Auth (`auth.users`), `profiles` (user_id, display_name, onboarding_step, onboarding_completed_at, created_at).
- Every user table carries `user_id uuid references auth.users on delete cascade`; Start over uses one server function that deletes in dependency order.
- `app_events` (envelope in [README](README.md)); `deletion_jobs` (user_id, requested_at, finished_at, attempts) for retryable deletion.
- Migrations in `supabase/migrations/` only; RLS policy tests in CI.

## Analytics events

| event_name | props | Feeds |
|---|---|---|
| `sign_up_completed` | `method` (`google` / `email`) | M9 (funnel start) |
| `sign_in` | `method` | — |
| `sign_out` | — | — |
| `start_over_confirmed` | `days_since_signup` | — |
| `account_deleted` (anonymous counter, no user_id) | `days_since_signup` | — |

## Open questions

1. **Sign in before or after onboarding** (Q20)? *Default: before; it keeps every answer in the database from the first step and avoids merging an anonymous session later.*
2. **Start over scope** (Q19): the prototype wipes everything. *Default: wipe all taste data, lists and Passport; keep the account and display name.*
3. Should deleted users' anonymised events stay for the model study? *Default: no; deletion removes them. The study uses only data present at export time.*
4. Magic link vs one-time code for email sign-in (links break when opened on another device). *Default: magic link; add a 6-digit code if friends report problems.*
