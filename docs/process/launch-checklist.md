# Launch-to-friends checklist (issue #113)

Everything to check before the owner invites friends to the production app. Each item says who does it:
**[owner]** needs the owner's accounts (Vercel, Supabase, Google Cloud, DeepSeek) or the owner's phone;
**[dev]** is done by the main session or a role agent, read-only, and reported back. Tick an item only after looking
at the real setting or screen, not from memory. Nothing here changes code; if a check fails, open an issue.

Production URL: <https://flavor-hunter.vercel.app> (README). If a custom domain is added later, repeat the
Supabase and Google sections for it.

## 1. Vercel production environment variables

Set in Vercel → Project → Settings → Environment Variables, scope **Production**. Names only here; never paste a
value into the repo, an issue or a chat. `NEXT_PUBLIC_*` values are built into the browser code, so after changing
one, redeploy production.

| Variable | Read in | Needed | What breaks without it |
|---|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | `apps/web/src/lib/supabase-browser.ts`, `apps/web/src/server/env.ts`, `apps/web/src/app/api/health/route.ts` | Required | Every screen: sign-in, data, health check |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | `apps/web/src/lib/supabase-browser.ts` (browser and server clients) | Required | Sign-in and every signed-in request |
| `SUPABASE_SECRET_KEY` | `apps/web/src/server/env.ts` (`getServerEnv`), used by `src/server/supabase/admin.ts`, the catalog snapshot (`src/server/catalog/snapshot.ts`), AI call log and limits (`src/server/ai/supabase-deps.ts`), Delete account, the rating study | Required, server only | Today and Swipe (no catalog), AI features, Delete account |
| `DEEPSEEK_API_KEY` | `apps/web/src/server/ai/config.ts` (`DEEPSEEK_API_KEY_VAR`), read at call time in `src/server/ai/run.ts` and `src/server/ai/recipe/supabase-deps.ts` | Required for launch, server only (owner decision 2026-12-28: AI reasons, recipes, dish lookup and enrichment are part of the friends test) | Without it AI reasons, recipes, dish lookup and enrichment fall back to their no-AI states |
| `VERCEL_ENV` | `apps/web/src/app/dev/*/page.tsx` | Set by Vercel | Dev pages would show on production |
| `NEXT_PUBLIC_EMAIL_SIGN_IN` | `apps/web/src/app/(auth)/welcome/email-sign-in.ts` (AC-09-18) | Optional; leave unset at launch | Unset or any value but `off`: "Continue with email" shows everywhere, production included. `off` (then redeploy) hides it and sends `/welcome/email` to `/welcome` |

Not for Vercel (CI, pipeline or local only): `FH_REQUIRE_SUPABASE_TESTS`, `DATABASE_URL`, `FH_TEST_DATABASE_URL`,
`FH_REQUIRE_DB_TESTS`, `FH_CATALOG_CSV`, `FH_CATALOG_COUNTRIES_JSON`, `FH_EXTERNAL_DIR`, `FH_STAGING_DIR`,
`FH_PIPELINE_CONFIG` (`.env.example`).

- [x] [owner] (verified by dev 2026-12-28, `vercel env ls --environment production`, names and types only) The four variables above exist for **Production** (not only Preview), with the live Supabase project's URL and keys and the DeepSeek key.
- [x] [owner] (verified by dev 2026-12-28: both listed as type Secret, value hidden; the two public variables are Config) `SUPABASE_SECRET_KEY` and `DEEPSEEK_API_KEY` are marked Sensitive, and no variable holding a secret starts with `NEXT_PUBLIC_`.
- [x] [owner] (verified by dev 2026-12-28: production deploys come from pushes to `main`) Settings → Git: the production branch is `main` (`apps/web/vercel.json` builds only `main` and `wave/**`).
- [x] [owner] (verified by dev 2026-12-28: the signed-out smoke run (section 8) loads production pages without a Vercel login) Settings → Deployment Protection: production is public (Vercel Authentication, if on, covers previews only), so friends do not hit a Vercel login.
- [x] [owner] (verified by dev 2026-12-28 (`vercel ls`): latest production deployment from current `main`, Ready) The latest production deployment is from the current `main` and its status is Ready.
- [x] [dev] (2026-12-28: all 5 checks passed against the live project) `node scripts/smoke/prod_smoke.mjs https://flavor-hunter.vercel.app --expect-supabase <live project URL>` passes (signed-out GET checks only, see section 8).

## 2. Supabase Auth (live project dashboard)

`supabase/config.jsonc` configures the **local** stack only; the live project is set in the dashboard. The app sends
Google and the email link back to `<origin>/auth/callback?method=google|email` (`apps/web/src/server/auth/callback.ts`),
built from the request's own origin, so the allow list must cover the production origin.

- [x] [owner] (owner, 2026-12-28) Authentication → URL Configuration → Site URL is `https://flavor-hunter.vercel.app`.
- [x] [owner] (owner, 2026-12-28) Redirect URLs include `https://flavor-hunter.vercel.app/**`. `localhost:3000` and the Vercel preview pattern may stay (known-issues row of 2026-12-19 lists the three patterns the owner checked then).
- [x] [owner] (owner, 2026-12-28) Authentication → Providers → Google is enabled, with the Client ID and secret of the Google OAuth client from section 3.
- [x] [owner] (done by the owner, 2026-12-28) Authentication → Emails → SMTP Settings: turn on custom SMTP with the owner's Gmail (owner decision 2026-12-28; blocker B1 below): host `smtp.gmail.com`, port 465, username = the Gmail address, password = a Google app password (entered only in the Supabase dashboard; never written in the repo, a PR or a chat), sender name "Flavor Hunter". Until this is on, the live project uses Supabase's built-in email service, which sends only to the project team's addresses and a few emails per hour.
- [x] [owner] (passed, owner, 2026-12-28) Send a test sign-in link to an address outside the project team and open it in the same browser; it signs in.
- [x] [owner] (owner, 2026-12-28) Authentication → Rate Limits: set "emails sent" to 30 per hour (owner decision 2026-12-28, after custom SMTP is on) and note the other current values in the PR (sign-ups and sign-ins, token refresh). The local values in `supabase/config.jsonc` (`auth.rate_limit`) do not apply to the live project.
- [ ] [owner] Project plan: if the project is on the Free plan, note that inactive Free projects can be paused; agree who watches for that during the friends test.

## 3. Google OAuth consent screen and client (Google Cloud Console)

Supabase does the Google exchange, so Google sends the user to Supabase first, then Supabase sends them to the app.

- [x] [owner] (owner, 2026-12-28) OAuth consent screen (Google Auth Platform → Branding): app name "Flavor Hunter", a support email the owner reads, the privacy page `https://flavor-hunter.vercel.app/privacy` as the privacy policy link, `flavor-hunter.vercel.app` (and the live project's `<ref>.supabase.co`) under authorized domains.
- [x] [owner] (owner, 2026-12-28) Data access (scopes): only `openid`, `.../auth/userinfo.email` and `.../auth/userinfo.profile`. No sensitive scope, so no Google verification is needed.
- [x] [owner] (owner, 2026-12-28: **In production**) Audience: choose one (open question Q2): **Testing** (only listed test users can sign in, at most 100; add every friend's Google address) or **In production** (anyone with a Google account; basic scopes need no review). Uploading a logo starts a brand review, so skip the logo for now.
- [x] [owner] (owner, 2026-12-28) Clients → the Web client used by Supabase: Authorized redirect URI is exactly `https://<live project ref>.supabase.co/auth/v1/callback` (copy it from Supabase → Providers → Google). Authorized JavaScript origin `https://flavor-hunter.vercel.app` may be added; it is not required for this flow.
- [ ] [owner] Known cosmetic point: the Google account chooser says "continue to `<ref>.supabase.co`", not the app name, until a Supabase custom domain is set (paid). Accept for the friends test, or note it.

## 4. Rate limits and AI spend caps

| Limit | Where | Current value |
|---|---|---|
| AI calls per user per minute (all kinds) | `apps/web/src/server/ai/config.ts` `AI_RATE_LIMITS.perMinute` | 10 |
| AI reasons per user per rolling 24 h | `AI_RATE_LIMITS.perDay.reasons` | 60 |
| AI recipes and recipe tweaks per user per 24 h | `AI_RATE_LIMITS.perDay.recipes` | 20 |
| AI dish lookups per user per 24 h | `AI_RATE_LIMITS.perDay.lookups` | 10 |
| Enrichment | per-minute limit only (`AI_LIMIT_GROUP.enrich = null`) | none per day |
| Output tokens per call | `AI_MAX_TOKENS` | reasons 1,000 · enrich 1,500 · lookup 1,000 · recipe 3,000 |
| Time limit per call | `AI_TIMEOUT_MS` | reasons 8 s · enrich 10 s · lookup 15 s · recipe 30 s |
| Cache (cache hits do not count or cost) | `AI_CACHE_TTL_MS` | reasons 1 day · recipes 30 days · lookup 30 days · enrich 90 days |
| Global spend cap in the app | none | no app-wide daily cap exists |
| DeepSeek account balance | DeepSeek platform (owner) | $5 prepaid, auto top-up off (2026-12-28); the balance is the only hard cap |
| Supabase Auth limits | Supabase dashboard (section 2) | emails sent 30 per hour (owner, 2026-12-28) |

The limits are counted per user from `ai_calls` (`apps/web/src/server/ai/limits.ts`); they are always on, with no
flag to switch them off. If the count cannot be read, the call is refused (fails closed).

- [x] [dev] (2026-12-28, main 0b3d927: all match) Confirm the values above still match `apps/web/src/server/ai/config.ts` on the deployed commit.
- [x] [owner] DeepSeek platform: balance prepaid at $5 with auto top-up off, so the balance is the spend cap (owner, 2026-12-28).
- [x] [owner] (resolved 2026-12-28: refused; the Phase B migration removes the user's delete and update on `ai_calls`, AC-08-28) Accept or refuse the known gap (blocker B2): a signed-in user can delete their own `ai_calls` rows through the Data API and so reset their own AI limits.
- [ ] [dev] One week after the invitations: read the `ai_call` logs and propose new limits (feature 08 open question 1).

## 5. Catalog state on live

Read-only checks with the reviewed helper `live_ro_q.py` (`docs/process/hooks.md`, run from the repo root in its
fixed form, one statement per query). Not run as part of this PR. Compare with the numbers in the latest pipeline
run report and stop on any mismatch.

| Check | Query | Expect |
|---|---|---|
| Migrations up to date | `select max(version) from supabase_migrations.schema_migrations` | equals the newest file in `supabase/migrations/` on `main` (20261227440000 when this was written; newer if PR #362 or later merged with a migration) |
| Dishes shown vs hidden | `select source, count(*) from public.dishes group by source` | `catalog` rows > 0; `relabel_pending` rows are hidden from users by design |
| Active engine config | `select version, created_at from public.engine_config where is_active` | exactly one row; the version the last publish wrote |
| Dietary labels present | `select count(distinct dish_id) from public.dish_dietary` | equals the number of `catalog` dishes |
| Search names | `select count(*) from public.dish_search_names` | > 0 |
| Places for onboarding step 1 | `select count(*) from public.places` | > 0 |
| Cook / eat-out fields loaded (known issues A2, A3) | `select count(*) filter (where make_time_min is not null), count(*) filter (where eat_out_us is not null), count(*) from public.dishes where source = 'catalog'` | non-null counts close to the total |

- [x] [dev] (2026-12-28, after #362 went live and merged at aaf47f1; results in the PR) Run the seven queries and paste the results into the PR.
  - Migrations: 20261228100000, the newest file on `main`.
  - Dishes: `catalog` 2306, `relabel_pending` 162.
  - Active engine config: one row, `profile-heuristic-0.3.0+weights-llm13-coarse2-provisional`, the version in `data/seed/engine_config.json` (unchanged since 2026-12-18, so publish kept the row).
  - Dietary labels: 2468 distinct dishes. That is every dish, `catalog` and `relabel_pending` (2306 + 162), so every `catalog` dish has labels; the expectation above counted `catalog` only.
  - Search names: 7045. Places: 210.
  - Cook / eat-out fields: 2306 and 2306 of 2306 `catalog` dishes.
- [x] [dev] (2026-12-28: none pending; live matches `main`) If a migration is pending live, stop: it goes live through the normal live-step rules (CLAUDE.md), not from this checklist.
- [x] [owner] (decided 2026-12-28, coordinator: #362 must be live before the invitations) Decide whether the open catalog work (PR #362 composition draft fixes, issue #355) must be live before the invitations or can follow.

## 6. Smoke test on a real phone (owner)

On the owner's own phone, mobile data or home Wi-Fi, in the normal browser (Safari on iPhone), at
`https://flavor-hunter.vercel.app`. Use a Google account that has never signed in to the app, so onboarding runs from
the start. Write down the step number of anything that looks wrong, with a screenshot.

- [x] [owner] (owner, 2026-12-28) 1. Open the URL. The welcome screen shows "Flavor Hunter", the one-line promise, "Continue with Google" and "Continue with email".
- [x] [owner] (owner, 2026-12-28) 2. Tap "Continue with Google", pick the test account, allow. You land on onboarding step 1 "Where's home?" (not an error, not the welcome screen again).
- [x] [owner] (owner, 2026-12-28) 3. Onboarding: pick a home place, Continue; search and add three favourite dishes, Continue; tick one food rule (e.g. No pork), Continue; keep the heat level, tap "Build my taste".
- [x] [owner] (owner, 2026-12-28) 4. Step 5: answer the 10 cards, tap Done. "Your starting dishes" shows the three favourites.
- [x] [owner] (owner, 2026-12-28) 5. Today: tap "Show my picks". Dish cards appear, each with a plain-language reason; none of them breaks the rule picked in step 3.
- [x] [owner] (owner, 2026-12-28) 6. Swipe tab: swipe a few cards both ways. The stack moves on and an undo is offered.
- [x] [owner] (owner, 2026-12-28) 7. Back on Today, tap "Eat this" on one card. The card shows it is chosen; undo it once, then choose it again.
- [x] [owner] (owner, 2026-12-28) 8. On a card tap "Recipe". The card turns to its recipe; scroll it, then tap "Back to card". The front comes back and the tab bar is still visible.
- [x] [owner] (owner, 2026-12-28) 9. My Taste tab: the screen opens, the dish from step 7 and the favourites appear in their lists, the food rule from step 3 is listed.
- [x] [owner] (owner, 2026-12-28) 10. Close the browser tab, open the URL again: you are still signed in and land on Today.
- [x] [owner] (owner, 2026-12-28) 11. My Taste → Settings (top bar) → Account: the Google email is shown. Tap "Sign out". You are back on the welcome screen; opening `/today` sends you to the welcome screen.
- [x] [owner] (owner, 2026-12-28) 12. Sign in again with the same account: you land on Today (onboarding is not repeated).
- [x] [owner] (owner, 2026-12-28) 13. Optional clean-up: Settings → Delete account removes the test account, so the next test starts fresh.
- [x] [owner] (owner, 2026-12-28) 14. Repeat steps 1 to 5 on a second phone or a friend's phone with another Google account (if the consent screen is in Testing, add that account first).

## 7. Known blockers and risks

| # | Item | Source | Blocks the invitation? |
|---|---|---|---|
| B1 | Email sign-in reaches only the project team: Supabase's built-in email service. A friend who taps "Continue with email" gets no link. Owner decision 2026-12-28 (replaces 2026-12-19 "Google until a custom SMTP provider with an owned domain"): custom SMTP through the owner's own Gmail (app password), set in the Supabase dashboard by the owner; no code change and no sending domain needed. | `docs/known-issues.md` (2026-12-19) | Resolved 2026-12-28: Gmail SMTP is on and the owner's non-team test link worked (section 2). Email sign-in stays on at launch (`NEXT_PUBLIC_EMAIL_SIGN_IN` unset); if delivery is not working before the invitations, set `NEXT_PUBLIC_EMAIL_SIGN_IN=off` for Production and redeploy |
| B2 | A user can reset their own AI rate-limit counts by deleting their `ai_calls` rows through the Data API. Spend is then capped only by the DeepSeek balance. | `docs/known-issues.md` (2026-12-18) | Owner decision; acceptable for invited friends if the DeepSeek balance is small |
| B3 | An email link works only in the browser that asked for it (PKCE cookie); opened from a mail app's in-app browser it fails. | `docs/known-issues.md` (2026-12-18) | Only if email sign-in is offered (B1) |
| B4 | Soy and egg composition is still mostly `unknown`, so users with those rules see few dishes (unknown is hidden by design). | `docs/known-issues.md` (2026-12-18) | No; tell friends with those rules to expect a short list |
| B5 | Google shows `<ref>.supabase.co` on its account chooser. | section 3 | No |
| B6 | No app-wide AI spend cap; only per-user limits and the DeepSeek balance. | section 4 | No, if the balance is set |

## 8. Automated signed-out checks

`scripts/smoke/prod_smoke.mjs` (tested in `apps/web/src/ci/prod-smoke.test.ts`) sends five GET requests with no
cookies: `/api/health` answers ok with an https Supabase URL (optionally the expected one) and no secret pattern;
`/welcome` shows both sign-in buttons; `/today` redirects to `/welcome`; `/privacy` is public; `/dev/ui` is a 404 on
production. It never signs in, writes or calls the AI. Run it after every production deploy during the friends test.

## 9. After the checklist

- [x] [owner] (owner, 2026-12-29: "the phone check is fine, I'm sending the invitations now") Send the invitations (with the note "sign in with Google" if email sign-in was turned off for B1).
- [ ] [dev] Copy the decisions in the PR description to `docs/decisions.md` at sprint close.
