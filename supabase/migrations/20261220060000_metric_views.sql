-- Product metric views M1-M9 over public.app_events (issue #112; PRD section 9, IDs in docs/features/README.md).
--
-- One view per metric, all users together, all time, for the owner to review. No targets in v1. Events and props
-- are the ones the app writes today (docs/features/*.md "Analytics events"):
--
--   metric_today_sessions               helper: one row per Today session (an app session holding today_opened;
--                                       a session ends after 30 minutes without an event, see log-event.ts)
--   metric_m1_time_to_eat_this          eat_this from Today: seconds_since_today_open, median and mean
--   metric_m2_today_sessions_eat_this   share of Today sessions that end in an Eat this from Today (not undone)
--   metric_m3_home_pick_chosen          Today Eat this taps on the Taste of home pick vs the other picks
--   metric_m4_swaps_per_session         swap_applied / swap_reverted per Today session
--   metric_m5_swipe_batch_completion    swipe batches started vs completed (the last card swiped and applied)
--   metric_m6_acceptance_by_first_batch M2's share, split by picks_shown.after_first_batch (first picks of the session)
--   metric_m7_feedback_response         feedback_opened meals answered (feedback_submitted), reason-chip use
--   metric_m8_not_for_me_undo           Not for me undone on Today cards; Swipe nopes undone (mis-tap proxy)
--   metric_m9_onboarding                onboarding_started vs onboarding_completed, duration_ms
--
-- Counting rules:
--   * An "Eat this from Today" is an eat_this event with props.source = 'today'. M1 and M3 count every tap (an undone
--     tap was still a decision); M2 and M6 count a session only if, for some dish, its Today eat_this events
--     outnumber that session's eat_this_undone events for the same dish.
--   * M7: since Sprint 5 there is no automatic "How was it?" prompt; feedback starts when the user opens a meal from
--     Recently eaten (feedback_opened, source recently_eaten). The response rate is answered meals / opened meals
--     (distinct meal_log_id); reason-chip use is the share of Not for me answers with at least one reason.
--   * Props are read defensively: a number or boolean prop of the wrong JSON type counts as missing.
--   * Shares are rounded to 4 decimals; a share with an empty denominator is null.
--
-- Server-only: the views run with the caller's rights (security_invoker), and only service_role (the server's
-- secret-key client) may select them; anon and authenticated get nothing. The owner reads them in the SQL editor.

create view public.metric_today_sessions
    with (security_invoker = true)
as
with per_session as (
    select
        user_id,
        session_id,
        bool_or(event_name = 'today_opened') as is_today,
        count(*) filter (where event_name = 'picks_shown') as picks_shown,
        (array_agg(
            case when jsonb_typeof(props -> 'after_first_batch') = 'boolean'
                 then (props ->> 'after_first_batch')::boolean end
            order by server_ts, event_id
        ) filter (where event_name = 'picks_shown' and jsonb_typeof(props -> 'after_first_batch') = 'boolean'))[1]
            as after_first_batch,
        count(*) filter (where event_name = 'swap_applied') as swaps_applied,
        count(*) filter (where event_name = 'swap_reverted') as swaps_reverted
    from public.app_events
    group by user_id, session_id
),
eats as (
    select
        user_id,
        session_id,
        props ->> 'dish_id' as dish_id,
        count(*) filter (where event_name = 'eat_this' and props ->> 'source' = 'today') as eaten,
        count(*) filter (where event_name = 'eat_this_undone') as undone
    from public.app_events
    where event_name in ('eat_this', 'eat_this_undone')
    group by user_id, session_id, props ->> 'dish_id'
),
ended as (
    select distinct user_id, session_id from eats where eaten > undone
)
select
    s.user_id,
    s.session_id,
    s.picks_shown,
    s.after_first_batch,
    s.swaps_applied,
    s.swaps_reverted,
    (e.session_id is not null) as ended_in_eat_this
from per_session s
left join ended e on e.user_id = s.user_id and e.session_id = s.session_id
where s.is_today;

comment on view public.metric_today_sessions is
    'Helper for the metric views (issue #112): one row per Today session with its picks, swaps and whether it '
    'ended in an Eat this from Today. fh:server_only';

-- M1: time from opening Today to tapping Eat this.
create view public.metric_m1_time_to_eat_this
    with (security_invoker = true)
as
with taps as (
    select (props ->> 'seconds_since_today_open')::numeric as seconds
    from public.app_events
    where event_name = 'eat_this'
      and props ->> 'source' = 'today'
      and jsonb_typeof(props -> 'seconds_since_today_open') = 'number'
)
select
    count(*) as eat_this_taps,
    percentile_cont(0.5) within group (order by seconds) as median_seconds,
    round(avg(seconds), 2) as mean_seconds
from taps;

comment on view public.metric_m1_time_to_eat_this is
    'M1 (issue #112): seconds from opening Today to tapping Eat this, over every Eat this from Today. '
    'fh:server_only';

-- M2: share of Today sessions that end in Eat this.
create view public.metric_m2_today_sessions_eat_this
    with (security_invoker = true)
as
select
    count(*) as today_sessions,
    count(*) filter (where ended_in_eat_this) as sessions_ending_in_eat_this,
    round(count(*) filter (where ended_in_eat_this)::numeric / nullif(count(*), 0), 4) as share
from public.metric_today_sessions;

comment on view public.metric_m2_today_sessions_eat_this is
    'M2 (issue #112): share of Today sessions that end in an Eat this from Today that was not undone. '
    'fh:server_only';

-- M3: Taste of home pick chosen vs other picks.
create view public.metric_m3_home_pick_chosen
    with (security_invoker = true)
as
with taps as (
    select
        coalesce(
            case when jsonb_typeof(props -> 'is_home_pick') = 'boolean' then (props ->> 'is_home_pick')::boolean end,
            false
        ) as is_home
    from public.app_events
    where event_name = 'eat_this' and props ->> 'source' = 'today'
)
select
    count(*) as eat_this_taps,
    count(*) filter (where is_home) as home_pick_taps,
    count(*) filter (where not is_home) as other_pick_taps,
    round(count(*) filter (where is_home)::numeric / nullif(count(*), 0), 4) as home_share
from taps;

comment on view public.metric_m3_home_pick_chosen is
    'M3 (issue #112): Eat this taps from Today on the Taste of home pick vs the other picks. fh:server_only';

-- M4: swap use per Today session.
create view public.metric_m4_swaps_per_session
    with (security_invoker = true)
as
select
    count(*) as today_sessions,
    coalesce(sum(swaps_applied), 0)::bigint as swaps_applied,
    coalesce(sum(swaps_reverted), 0)::bigint as swaps_reverted,
    round(sum(swaps_applied)::numeric / nullif(count(*), 0), 4) as swaps_per_session,
    count(*) filter (where swaps_applied > 0) as sessions_with_swap,
    round(count(*) filter (where swaps_applied > 0)::numeric / nullif(count(*), 0), 4) as share_sessions_with_swap
from public.metric_today_sessions;

comment on view public.metric_m4_swaps_per_session is
    'M4 (issue #112): swaps applied and reverted per Today session. fh:server_only';

-- M5: Swipe batch completion (reaching card 10: the batch is completed when its last card is swiped and applied).
create view public.metric_m5_swipe_batch_completion
    with (security_invoker = true)
as
with started as (
    select distinct user_id, props ->> 'batch_id' as batch_id
    from public.app_events
    where event_name = 'swipe_batch_started' and props ? 'batch_id'
),
completed as (
    select distinct user_id, props ->> 'batch_id' as batch_id
    from public.app_events
    where event_name = 'swipe_batch_completed' and props ? 'batch_id'
)
select
    count(s.batch_id) as batches_started,
    count(c.batch_id) as batches_completed,
    round(count(c.batch_id)::numeric / nullif(count(s.batch_id), 0), 4) as completion_rate
from started s
left join completed c on c.user_id = s.user_id and c.batch_id = s.batch_id;

comment on view public.metric_m5_swipe_batch_completion is
    'M5 (issue #112): Swipe batches started vs completed (every card swiped and applied). fh:server_only';

-- M6: Today acceptance before vs after the first completed batch. A session's group is after_first_batch on its
-- first picks_shown; acceptance is M2's rule (the session ends in an Eat this from Today).
create view public.metric_m6_acceptance_by_first_batch
    with (security_invoker = true)
as
select
    g.after_first_batch,
    count(s.session_id) as sessions_with_picks,
    count(s.session_id) filter (where s.ended_in_eat_this) as sessions_ending_in_eat_this,
    round(count(s.session_id) filter (where s.ended_in_eat_this)::numeric / nullif(count(s.session_id), 0), 4)
        as acceptance
from (values (false), (true)) as g (after_first_batch)
left join public.metric_today_sessions s
    on s.after_first_batch = g.after_first_batch and s.picks_shown > 0
group by g.after_first_batch
order by g.after_first_batch;

comment on view public.metric_m6_acceptance_by_first_batch is
    'M6 (issue #112): share of Today sessions ending in Eat this, before vs after the first completed Swipe '
    'batch. fh:server_only';

-- M7: feedback response rate and reason-chip use.
create view public.metric_m7_feedback_response
    with (security_invoker = true)
as
with opened as (
    select distinct user_id, props ->> 'meal_log_id' as meal_log_id
    from public.app_events
    where event_name = 'feedback_opened' and props ? 'meal_log_id'
),
answers as (
    select
        user_id,
        props ->> 'meal_log_id' as meal_log_id,
        props ->> 'rating' as rating,
        case when jsonb_typeof(props -> 'n_reasons') = 'number' then (props ->> 'n_reasons')::numeric end
            as n_reasons
    from public.app_events
    where event_name = 'feedback_submitted'
),
answered as (
    select distinct o.user_id, o.meal_log_id
    from opened o
    join answers a on a.user_id = o.user_id and a.meal_log_id = o.meal_log_id
),
totals as (
    select
        (select count(*) from opened) as meals_opened,
        (select count(*) from answered) as meals_answered,
        (select count(*) from answers where rating = 'not_for_me') as not_for_me_answers,
        (select count(*) from answers where rating = 'not_for_me' and n_reasons > 0) as not_for_me_with_reasons,
        (select count(*) from public.app_events where event_name = 'feedback_undone') as answers_undone
)
select
    meals_opened,
    meals_answered,
    round(meals_answered::numeric / nullif(meals_opened, 0), 4) as response_rate,
    not_for_me_answers,
    not_for_me_with_reasons,
    round(not_for_me_with_reasons::numeric / nullif(not_for_me_answers, 0), 4) as reason_chip_share,
    answers_undone
from totals;

comment on view public.metric_m7_feedback_response is
    'M7 (issue #112): meals opened for feedback from Recently eaten that got an answer, and the share of Not for me '
    'answers with a reason chip. fh:server_only';

-- M8: Not for me undo rate. Today cards: card_signal not_for_me vs card_signal_undone not_for_me. Swipe: nope
-- actions vs swipe_undone whose undone card (the latest swipe_action at that batch and position) was a nope.
create view public.metric_m8_not_for_me_undo
    with (security_invoker = true)
as
with cards as (
    select
        count(*) filter (where event_name = 'card_signal') as card_not_for_me,
        count(*) filter (where event_name = 'card_signal_undone') as card_not_for_me_undone
    from public.app_events
    where event_name in ('card_signal', 'card_signal_undone') and props ->> 'signal' = 'not_for_me'
),
swipes as (
    select
        (select count(*) from public.app_events
          where event_name = 'swipe_action' and props ->> 'action' = 'nope') as swipe_nopes,
        (select count(*) from public.app_events u
          where u.event_name = 'swipe_undone'
            and (select a.props ->> 'action'
                   from public.app_events a
                  where a.user_id = u.user_id
                    and a.event_name = 'swipe_action'
                    and a.props ->> 'batch_id' = u.props ->> 'batch_id'
                    and a.props -> 'position' = u.props -> 'position'
                    and a.server_ts <= u.server_ts
                  order by a.server_ts desc, a.event_id desc
                  limit 1) = 'nope') as swipe_nopes_undone
)
select
    c.card_not_for_me,
    c.card_not_for_me_undone,
    round(c.card_not_for_me_undone::numeric / nullif(c.card_not_for_me, 0), 4) as card_undo_rate,
    s.swipe_nopes,
    s.swipe_nopes_undone,
    round(s.swipe_nopes_undone::numeric / nullif(s.swipe_nopes, 0), 4) as swipe_undo_rate
from cards c cross join swipes s;

comment on view public.metric_m8_not_for_me_undo is
    'M8 (issue #112): share of Not for me undone, on Today cards and on Swipe nopes. fh:server_only';

-- M9: onboarding completion and duration. Each onboarding (Start over begins a new one) logs onboarding_started
-- once and onboarding_completed once when finished.
create view public.metric_m9_onboarding
    with (security_invoker = true)
as
with ev as (
    select
        user_id,
        event_name,
        case when jsonb_typeof(props -> 'duration_ms') = 'number' then (props ->> 'duration_ms')::numeric end
            as duration_ms
    from public.app_events
    where event_name in ('onboarding_started', 'onboarding_completed', 'onboarding_failed')
)
select
    count(*) filter (where event_name = 'onboarding_started') as onboardings_started,
    count(*) filter (where event_name = 'onboarding_completed') as onboardings_completed,
    count(*) filter (where event_name = 'onboarding_failed') as onboardings_failed,
    round(
        count(*) filter (where event_name = 'onboarding_completed')::numeric
            / nullif(count(*) filter (where event_name = 'onboarding_started'), 0),
        4
    ) as completion_rate,
    count(distinct user_id) filter (where event_name = 'onboarding_started') as users_started,
    count(distinct user_id) filter (where event_name = 'onboarding_completed') as users_completed,
    percentile_cont(0.5) within group (order by duration_ms)
        filter (where event_name = 'onboarding_completed') as median_duration_ms,
    round(avg(duration_ms) filter (where event_name = 'onboarding_completed'), 0) as mean_duration_ms
from ev;

comment on view public.metric_m9_onboarding is
    'M9 (issue #112): onboardings started vs completed, and how long a completed one took. fh:server_only';

-- Server-only: nothing for the browser roles, select for the server's secret-key client.
revoke all on
    public.metric_today_sessions,
    public.metric_m1_time_to_eat_this,
    public.metric_m2_today_sessions_eat_this,
    public.metric_m3_home_pick_chosen,
    public.metric_m4_swaps_per_session,
    public.metric_m5_swipe_batch_completion,
    public.metric_m6_acceptance_by_first_batch,
    public.metric_m7_feedback_response,
    public.metric_m8_not_for_me_undo,
    public.metric_m9_onboarding
from public, anon, authenticated, service_role;

grant select on
    public.metric_today_sessions,
    public.metric_m1_time_to_eat_this,
    public.metric_m2_today_sessions_eat_this,
    public.metric_m3_home_pick_chosen,
    public.metric_m4_swaps_per_session,
    public.metric_m5_swipe_batch_completion,
    public.metric_m6_acceptance_by_first_batch,
    public.metric_m7_feedback_response,
    public.metric_m8_not_for_me_undo,
    public.metric_m9_onboarding
to service_role;
