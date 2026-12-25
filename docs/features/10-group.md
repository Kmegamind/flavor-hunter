# 10 · Group recommendations

| | |
|---|---|
| Status | **Specify only (next round).** Build after the single-user loop works (decisions.md). Not in the prototype. |
| Source | HW2 user story US3 (Should); PRD §1 (group findings), §4 non-goals; decisions.md 2026-12-17 (group = core idea, option B); no design.md section or prototype screen |
| Depends on | 07 (eligibility per member), 11 (engine: per-user predictions), 09 (accounts, privacy), 02 (card anatomy, Eat this), 06 (stamps) |

## Summary

People eating together with different food cultures and rules often default to "safe" food that nobody really enjoys.
Group recommendations pick dishes for 2–4 people that break **nobody's** rules and that **everybody** is likely to
enjoy, with a short reason per person. Each member uses their own Flavor Hunter profile; nobody sees anyone else's
rules or allergies. The evidence is split (3 of 7 support, 2 of 7 say it is not a problem), so the first build is a
small, testable version.

## User stories

1. As someone planning dinner with friends who have different diets, I want dishes that fit everyone's rules, so that no one has to check or settle. (P1: a class dinner defaulted to pizza and bar food; P6, P5)
2. As someone who keeps getting it wrong with one friend, I want dishes we would both enjoy, so that the meal works for both of us. (P5: "I've tried a few times and gotten it wrong every time.")
3. As a group member with an allergy, I want my rules respected without announcing them to the group, so that I keep my privacy.
4. As a host, I want to invite people with a link and see picks within a minute, so that planning is not a project.
5. As someone who thinks "everyone orders their own", I want group picks to stay optional, so that the app does not get in the way. (P2, P3; "We don't meet just for the food." P2)

## Acceptance criteria (for the next round)

**Creating and joining**

- AC-10-01: Given a signed-in user, when they tap "Eat with others" on Today, then a group session is created with an invite link and a 6-character code, valid for 24 hours, and the host is the first member.
- AC-10-02: Given an invite link, when a signed-in user who finished onboarding opens it, then they join after one confirmation ("Join {host name}'s table?"); a user without an account is asked to sign up and finish onboarding first. (Q24)
- AC-10-03: Given a group, then it holds 2–4 members; a 5th join attempt shows "This table is full."
- AC-10-04: Given members, then each sees only display names (or "Guest 2") and the shared picks, never other members' rules, allergies, heat level, profile or history. **[privacy]**

**Picks**

- AC-10-05: Given the host picks Cook at home or Eat out and a hunger level, when they tap "Find dishes for us", then 3 dishes are shown within 3 s.
- AC-10-06: Given group picks, then every dish passes **every** member's 13 rules, skips and numbing limit, and is below the **lowest** heat ceiling among members; `unknown` statuses hide the dish for any member with that rule (07). **[safety]**
- AC-10-07: Given ranking, then dishes are ordered by the group score = average predicted enjoyment across members, and a dish is excluded if any member's predicted enjoyment is in that member's bottom band ("least misery" guard); ties prefer dishes no member has eaten (discovery).
- AC-10-08: Given the 3 picks, then they differ in cuisine region where possible, and at least one is from a member's home place when such a dish passes the guard (shown with "From {name}'s home" only if that member opted to show their home; otherwise no tag).
- AC-10-09: Given each pick, then the card shows the Today card anatomy plus "Fits everyone's rules" and one short line per member in plain words ("Ana: close to the laksa you loved"), with no scores.
- AC-10-10: Given no dish satisfies everyone, then the screen says "Nothing fits everyone's rules right now." and offers "Show dishes for most of us" only if the host confirms; those picks still pass every member's strict rules and only relax the enjoyment guard. **[safety]**

**Choosing and logging**

- AC-10-11: Given any member taps "We're eating this", then the dish is marked chosen for the group and each member gets a prompt "Did you eat {dish}?" on their device; a member's Eat this (meal log and stamp) is created only when that member confirms. **[rule PRD §6.5]**
- AC-10-12: Given members confirmed, then each can answer "How was it?" from their own Recently eaten (04); feedback updates only that member's profile.
- AC-10-13: Given a member leaves the group, then their rules stop applying from the next "Find dishes for us", and nothing about them stays visible to others.
- AC-10-14: Given the group session expires (24 h after creation or 6 h after a dish is chosen), then the invite stops working and the session becomes read-only history for its members.

**Evaluation and safety tests**

- AC-10-15: Given CI, then a test builds groups from synthetic members covering every pair of the 13 rules and confirms zero picks violate any member's rule or heat ceiling. **[safety]**
- AC-10-16: Given group sessions, then logs allow comparing, per session, whether each member was "willing to eat" at least one of the 3 picks (asked once after the session, yes/no per member) — the US3 acceptance from the interviews.
- AC-10-17: Given the US3 open question ("does one shared suggestion beat everyone ordering their own?"), then a pilot with pairs of friends runs before any wider launch; results are reported with confidence intervals, not as a target.

## Out of scope (next round's first build)

- Guests without accounts; more than 4 members; recurring groups or saved tables.
- Restaurant choice for the group (restaurant layer), splitting bills, booking.
- Family-style menus (several dishes to share) and per-person orders; voting rounds.
- Group chat or comments.

## Data dependencies

- Tables: `group_sessions` (id, host_user_id, mode, hunger, invite_code, created_at, expires_at, chosen_dish_id), `group_members` (group_id, user_id, joined_at, left_at, show_home), `group_picks` (group_id, dish_id, rank, per-member reason ids), `group_outcomes` (group_id, user_id, willing_to_eat, ate).
- RLS: members can read their group's session, picks and member display names only; each member's rules are read only by a server function that returns a combined eligibility mask, never the rules themselves.
- Engine: `rankGroup(members[], mode, hunger) → picks[3]` using each member's per-dish predicted enjoyment (11); same eligibility function as 07 applied per member.
- AI: one "Why this" line per member per pick (08), with the same banned-term rules; template fallback "Fits {name}'s taste for {flavour}".

## Analytics events

| event_name | props | Feeds |
|---|---|---|
| `group_created` | `group_id`, `mode`, `hunger` | group pilot |
| `group_member_joined` / `group_member_left` | `group_id`, `n_members` | group pilot |
| `group_picks_shown` | `group_id`, `n_members`, `relaxed_guard`, `dish_ids` | group pilot |
| `group_dish_chosen` | `group_id`, `dish_id`, `rank` | group pilot (analogue of M2) |
| `group_outcome` | `group_id`, `willing_to_eat`, `ate` | US3 acceptance |

## Open questions

1. **Accountless guests** (Q24). *Default: not in the first build; every member signs in and finishes onboarding (rules must be known to be safe).*
2. Aggregation rule: average with a least-misery guard (proposed) vs pure least misery vs pure average. *Default: average + guard; compare offline on the rating-tool data (11) before building.* Note (2026-12-25): the guard's "bottom band" in AC-10-07 is not a taste-model term (tolerance bands were retired 2026-12-23 and 12 has no enjoyment bands); it is defined in terms of 12 (score, down-rank, `excluded`) when this rule is decided, before the group build.
3. Should members be able to see "fits everyone's rules" broken down (e.g. "no peanuts")? *Default: no; only the combined statement, to protect privacy.*
4. Where does the entry point live: Today ("Eat with others") or a fourth tab? *Default: a button on Today; no new tab.*
