-- ai_calls: a signed-in user can no longer delete or update their own rows (#306 Phase B, feature 08 AC-08-28;
-- known issue 2026-12-18 / B2). The per-user rate limits (AC-08-02) count a user's recent ai_calls rows, so a user
-- who could delete them, or move created_at back, could reset their own limit. Rows are written only by
-- apps/web/src/server/ai/run.ts (insert) and read by the rate limits (select); nothing in the app updates or deletes
-- them. Start over keeps them (reset=keep) and deleting the account still removes them through the foreign key's
-- on delete cascade, which does not need a user privilege.
--
-- The table, its select and insert policies and its comment stay as in 20261218120000_ai_calls.sql (not edited).

drop policy if exists ai_calls_delete_own on public.ai_calls;
drop policy if exists ai_calls_update_own on public.ai_calls;

revoke update, delete on public.ai_calls from authenticated;
