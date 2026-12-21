# Visual design review: illustration, colour, type and motion (2026-12-21)

Scope: the look and the motion craft of the built app compared with the prototype, screen by screen, and a proposed
visual direction that restores personality inside the iOS-native system. Flows and feedback behaviour belong to the
parallel UX review. Nothing here changes code, tokens or DESIGN.md; proposed tokens go through DESIGN.md §4 later.

## Summary

1. Most of the visual gap is **intentional**: the owner-approved audit (2026-12-17) removed the sticker look, tilts, dotted
   background, per-dish colour wash, custom fonts, emoji UI icons and 16 of the prototype's 23 motions.
2. What the audit removed **without a replacement** is the problem: the prototype's personality lived in decoration, and
   the rebuild kept the structure but gave the brand no other place to live. The app now reads as a well-made settings app.
3. Three things the spec asked for were **not built or built thinner**: the Matcha "Eating this" done state (C15, §4.2),
   the new-stamp fade (A16, AC-06-05) and push/pop slides (§7 system transitions). Eat this vibrates 10 ms, not 30 ms (§7).
4. Measured in Chromium, the prototype defines 16 keyframe animations and 15 transition rules (the audit counted 23
   motions), many with overshoot curves (`cubic-bezier(0.3, 1.5–1.6, 0.5, 1)`); the app has about a dozen motion sites, all
   on `--ease-standard` or `--ease-sheet`, and none on the two payoff moments (Eat this, a new stamp).
5. The two **payoff screens** lost the most: the onboarding reveal and Picks refreshed went from full-screen Mango to a
   plain page and a white sheet with a 28 px sparkle. These are the moments users should remember.
6. **Illustration**: the prototype had none beyond emoji; the app has none at all. Empty states are a 48 px line icon.
   There is room for one small, owned illustration family where the screen has nothing else to show.
7. Brand colour is used correctly (Ube tint, Mango for home and stamps) but **only at control scale**; Apple's own
   branding guidance (2026) suggests moving brand colour into the content layer instead of spreading it on controls.
8. Recommended direction: **B "Passport ink"**: finish the spec'd motions, add four named motions as tokens, a Mango
   hero band on the two payoff screens, a rounded system face for display moments, and 6–8 two-colour ink illustrations.
9. Direction C ("sticker revival") would bring back the most warmth but reverses audit rows G7, G10, A2 and A14 and the
   DESIGN §11 "no bounce" rule; I do not recommend it now.
10. First wave: 7 issues, 4 of them S. Two need an owner decision because they reverse an approved audit row (O10, A16).

## Method

- Prototype (`../_backup_2026-12-17/pkg/prototype/flavor-hunter-prototype.html`) served locally and driven in Chromium
  with the stubs from `docs/design/capture_prototype.mjs`. Motion was measured, not read from the source: every 40 ms a
  page-side recorder logged `document.getAnimations()` (name, target, duration, easing, delay, iterations) through cover,
  onboarding, reveal, picks, Eat this, swap, recipe flip, Swipe drag and buttons, Picks refreshed and My Taste; the CSSOM
  was walked for every `animation`/`transition` rule (computed easing). Frame sequences were captured at fixed offsets.
- Built app: `origin/main` at 85052e8 on the local Supabase stack, driven by a throwaway copy of `e2e/main-flow.spec.ts`
  with screenshots (light and dark, 390 × 844) and `getAnimations()` at Eat this, a Swipe button and Picks refreshed.
  The e2e catalog is the annotation test set: dish names are "Annotation test dish NN" and carry no emoji, so app tiles
  show the fallback icon; the real-catalog card is `docs/design/app/dish-card-fixture-light.png`.
- Mock-ups of three directions as static HTML/CSS using the shipped tokens.
- Artefacts (not in git): side-by-side page `design-research/visual-design-review/comparison.html`, mock-ups
  `mock/directions.html`, raw motion logs `proto-anims.json`, `proto-css-rules.txt`, `app-anims.txt`, all in the session
  scratchpad.

## Motion inventory (measured)

### Prototype

| Where | What animates | Duration / easing (computed) | Loop |
|---|---|---|---|
| Cover | 10 emoji float + counter-rotate (`cvfloat`), staggered 370 ms | 5.5 s ease-in-out | infinite |
| Cover | badge `pop`; title, slogan, button `popin` (translateY 16 + scale 0.94) staggered 100/250/400 ms | 600 ms `cubic-bezier(0.3, 1.5–1.6, 0.5, 1)` (overshoot) | once |
| Building / Calculating overlay | orbit spin; 2 pulse rings; core emoji wobble; step text `stepin`; progress ring stroke; bars settle with overshoot; orbs fly in | 6 s linear; 1.4 s ease-out; 0.9 s; 350 ms; 4.4 s / 3.2 s linear; 700 ms `(0.3, 1.5, 0.5, 1)`; 700 ms `(0.6, -0.3, 0.7, 1)` | mixed |
| Reveal, Picks refreshed | sheet `rise` 60 px; backdrop fade; `pop` items staggered 120 ms | 300 ms `(0.2, 1.2, 0.4, 1)`; 200 ms; 500 ms `(0.3, 1.6, 0.5, 1)` | once |
| Today picks | stack `popin` | 450 ms `(0.3, 1.5, 0.5, 1)` | once |
| Busy loader (picks, swap, recipe, Swipe) | pot wobble, 3 steam puffs, 3 bouncing dots, loader pop | 0.9 s; 1.4 s ease-out; 1 s; 250 ms `(0.2, 1.4, 0.4, 1)` | infinite |
| Swap | card Y-flip | 350 ms ease | once |
| Recipe | flip out / in | 170 ms ease-in / 240 ms `(0.2, 1.2, 0.4, 1)` | once |
| Toast | `toastin` 20 px rise | 300 ms `(0.2, 1.3, 0.4, 1)` | once |
| Swipe | fly-off | 250 ms ease-in | once |
| My Taste | new stamp `drop` (from -40 px, scale 1.4, to its tilt) | 700 ms `(0.3, 1.6, 0.5, 1)` | once |
| Buttons, tiles, chips | press offset / scale | 80–150 ms | n/a |
| Reduce Motion | global override to 1 ms, 1 iteration | n/a | n/a |

### Built app (origin/main)

| Where | What animates | Duration / easing | Notes |
|---|---|---|---|
| Swipe | fly-off, spring back, next card up (Web Animations API) | 250 / 300 ms, `--ease-standard` / `--ease-sheet` | measured at a button tap: 2 animations, 250 ms |
| Sheet | scrim fade, slide | `--duration-sheet` `--ease-sheet` | |
| Toast | opacity + 8 px translate | `--duration-base` | |
| Today card, AI reason | fade-in (`starting:opacity-0`), cross-fade | `--duration-base` | |
| Segmented control | pill slide | `--duration-base` | |
| Bands | edge and marker slide | `--duration-band` | |
| Menu, dialog | scale + fade | `--duration-base` | |
| Progress, buttons | colour / opacity | `--duration-fast` | |
| Placeholder | pulse | 1.2 s | |
| **Eat this** | nothing (0 animations measured) | n/a | button turns grey disabled; 10 ms vibrate |
| **New stamp** | nothing | n/a | AC-06-05 fade not built |
| **Push / pop** (Recipe, lists, Passport) | nothing (instant route change) | n/a | §7 lists push/pop as a system-style transition |

## Gap inventory

Gap type: **intentional** (audit or DESIGN removed it), **not built** (spec'd, missing), **built thinner** (built, but
less than spec), **regression** (worse than both prototype and spec). Severity is for personality and feedback, not safety.

| Screen | Element | Prototype | Built | Spec says | Gap type | Severity |
|---|---|---|---|---|---|---|
| Today | Eat this done state | Matcha button, check icon, toast | Grey disabled "Eating this", toast | Matcha done state with checkmark (C15, §4.2 `--color-matcha` "Eating this" done state) | built thinner | High |
| Today | Eat this haptic | 30 ms | 10 ms | 30 ms on Eat this (§7, A23) | built thinner | Low |
| My Taste | New stamp | 700 ms drop with overshoot + tilt | No motion | 200 ms fade + light haptic (A16, AC-06-05) | not built | High |
| All pushed screens | Push / pop | Card flip (removed) | Instant route swap | Slide 100 % / 30 % parallax, `--duration-sheet` (§7) | not built | Medium |
| Reveal | Payoff | Full-screen Mango, tags pop in, 3 dish emoji | Plain page, tint-soft tags, list | Plain page, no pop-in (O10, §6.2) | intentional | High (lost moment) |
| Picks refreshed | Payoff | Full-screen Mango, 3.4 s overlay, pop-ins | White sheet, 28 px Mango sparkle, band slide | Same as built (§6.6, A13, A14) | intentional | High (lost moment) |
| Welcome | First impression | Purple cover, emoji cloud, tilted badge | Title + subtitle + two buttons | Plain welcome (O1, A1) | intentional | Medium |
| Today | Dish card colour | Whole card washed in region hue + big circle, emoji 56 px tilted | Neutral card, hue on a 64 px tile | Hue only on the tile (G10) | intentional | Medium |
| Today | Hunger control | Three emoji tiles | Segmented control | Segmented control | intentional | Low |
| Today | Picks appearing | 450 ms pop-in with overshoot | 200 ms fade | 200 ms fade (A2) | intentional | Low |
| Swipe | Drag label | Tilted "LIKE" sticker with border | Plain coloured word | Plain word on a pill (S6) | intentional | Low |
| Swipe | Batch progress | 10 slots fill with each dish's emoji | 10 plain segments | Segments (A12) | intentional | Medium (lost "collection" feel) |
| Swipe, Today, My Taste | Empty states | 🍽️ emoji in a dashed box, warm copy | 48 px line icon, title, message | ContentUnavailable (5.12) | intentional | Medium |
| All | Display type | Bricolage Grotesque 800, hard text shadow | SF bold | System stack (G1) | intentional | Medium |
| All | Busy loaders | Steaming pot, wobbling emoji, bouncing dots | Inline spinner, placeholder pulse | Inline (A20, T11) | intentional | Low (good change) |
| My Taste | Identity card | Ube card, tilted level badge, wavy pattern, washed tags | Ube card, flat | Ube card (§6.8) | intentional | Low |
| Passport | Stamps | Tilted, hard shadow, short name inside ring | Upright Mango ring, flag, name below | §5.14 | intentional | Low |
| Onboarding 2 | Chosen favourites | Washed cards with emoji and flavour chips | Rows with tile, name, place | Rows with up to 3 flavour word tags (§6.2) | intentional (tags: check with real catalog) | Low |
| Tab bar | Selected tab | Ube-soft capsule behind icon | Tint icon + label | System tab bar (A8) | intentional | Low |
| Tab bar | New badge | Dot | 8 px Mango dot, appears without motion | Dot (N2) | intentional | Low |

No regression against both prototype and spec was found in the screens captured.

## External evidence

- **Apple HIG, Motion** ([developer.apple.com/design/human-interface-guidelines/motion](https://developer.apple.com/design/human-interface-guidelines/motion.md)):
  "Add motion purposefully, supporting the experience without overshadowing it"; "Aim for brevity and precision in
  feedback animations"; "In apps, generally avoid adding motion to UI interactions that occur frequently"; "Let people
  cancel motion"; "Make motion optional" and supplement it with haptics. Supports: motion on Eat this and a new stamp
  (rare, meaningful), none on scrolling lists or every swipe.
- **Apple HIG, SF Symbols, Animations** ([sf-symbols](https://developer.apple.com/design/human-interface-guidelines/sf-symbols.md)):
  Bounce "can help communicate that an action occurred"; Replace (down-up, up-up, off-up) for state changes; Draw On
  (SF Symbols 7) "to convey progress ... or to reinforce the meaning of a symbol"; "Apply symbol animations judiciously";
  "Consider your app's tone". WWDC23 session 10258 ([video](https://developer.apple.com/videos/play/wwdc2023/10258/))
  separates discrete effects (one-off, on events) from indefinite effects (tied to a state, removed when it ends). Supports
  the "check draws on" confirmation and a one-time badge pop, and the rule "loops only while something is loading".
- **Apple HIG, Branding** ([branding](https://developer.apple.com/design/human-interface-guidelines/branding.md), refined
  2026-09-09): "Apply your app's accent color judiciously ... To express your brand through color, consider moving it into
  the content layer"; "Express your brand with familiar components"; a custom font can work "for headlines and
  subheadings while using system fonts for body copy"; branding belongs on a welcome or onboarding screen, not a launch
  screen. Supports: Mango hero band on payoff screens, a display face only for large moments, no brand on controls.
- **Apple HIG, Playing haptics** ([playing-haptics](https://developer.apple.com/design/human-interface-guidelines/playing-haptics.md)):
  "Use haptics consistently", "complement other feedback ... match the intensity and sharpness of a haptic with the
  intensity and sharpness of the animation it accompanies", "Avoid overusing haptics", success notification "indicates
  that a task or action has completed". Supports pairing the Eat this check with the success haptic, and only there.
- **WCAG 2.2 SC 2.3.3 Animation from Interactions** (AAA) ([w3.org](https://www.w3.org/WAI/WCAG22/Understanding/animation-from-interactions.html)):
  "Motion animation triggered by interaction can be disabled, unless the animation is essential". The app already cuts
  all motion under Reduce Motion; every new motion below states its fallback.
- **Duolingo + Rive** ([rive.app blog](https://rive.app/blog/creative-technologists-duolingo-s-solution-to-the-designer-to-developer-handoff)):
  Duolingo first used Rive "for reward animations" (a chest shaking, gems flying out), then characters; animators build
  timelines, creative technologists build the state machine, engineers get inputs plus a spec. Lesson for us: delight is
  concentrated on reward moments, and the hand-off is a documented asset with named inputs, not ad-hoc CSS.
- **Headspace** ([It's Nice That, 2024 rebrand](https://www.itsnicethat.com/articles/italic-studio-headspace-graphic-design-project-250424)):
  illustration carries the brand, now with "a range of faces expressing a range of emotions beyond a smile"; animation is
  kept to "help simplify complex ideas". Figma's case study ([figma.com](https://www.figma.com/blog/building-a-design-system-that-breathes-with-headspace/))
  covers colour variables for light/dark but says nothing about illustration or motion, so I cannot cite a Headspace
  motion-token spec.
- **Airbnb Lottie**: [lottie-web](https://github.com/airbnb/lottie-web) is MIT, renders Bodymovin JSON from After Effects
  to SVG, canvas or HTML. The Airbnb announcement page timed out; its claims are not cited.
- **Rive web runtime** ([rive-wasm](https://github.com/rive-app/rive-wasm), [web docs](https://rive.app/docs/runtimes/web/web-js)):
  MIT; packages `@rive-app/webgl2` and a smaller `@rive-app/canvas-lite`. No size figures published there: could not verify bundle size.
- **React / Next.js view transitions** ([Next.js guide](https://nextjs.org/docs/app/guides/view-transitions), updated
  2026-11-16): "View transitions work in the App Router with no configuration. React 19.3 includes the `<ViewTransition>`
  component"; `<Link>` navigations are transitions; browser Back does not animate; the guide's reduced-motion recipe sets
  view-transition animation durations to 0. The app runs React 19.3.1 and Next 16.5.3, so push/pop needs no dependency.
- **CSS `linear()` easing** ([MDN](https://developer.mozilla.org/en-US/docs/Web/CSS/easing-function/linear)): Baseline
  since December 2023; many points "approximate any curve", so a gentle spring needs no library.
- **Open emoji / illustration assets**: Microsoft Fluent Emoji, [repo](https://github.com/microsoft/fluentui-emoji),
  [LICENSE](https://raw.githubusercontent.com/microsoft/fluentui-emoji/main/LICENSE): MIT, "Copyright (c) Microsoft
  Corporation". OpenMoji ([FAQ](https://openmoji.org/faq)): CC BY-SA 4.0, attribution required and ShareAlike applies to
  remixes. Noto Emoji ([repo](https://github.com/googlefonts/noto-emoji)): fonts OFL 1.1, image resources Apache 2.0 (from
  the search summary of the README; not re-read line by line).
- **`ui-rounded`** ([MDN font-family](https://developer.mozilla.org/en-US/docs/Web/CSS/font-family)): "The default user
  interface font that has rounded features". The page I read did not include the compatibility table: which browsers
  honour it could not be verified (my expectation, unverified: Safari on Apple platforms; others fall back).

Could not verify: Apple Fitness or Journal motion specifics, Airbnb's illustration-system details, any published
Headspace motion tokens, Rive and Lottie runtime sizes.

## Three directions (mock-ups)

Mock-ups: `mock/directions.html` (live, with "Replay motion" and Reduce Motion support) and PNGs `mock/mock-1..7-{light,dark}.png`.

| | A "Quiet iOS, finished" | **B "Passport ink" (recommended)** | C "Sticker revival" |
|---|---|---|---|
| Idea | Build what the spec already promised; add symbol-style confirmation | A + one owned two-colour illustration family + Mango hero band + rounded display face | Prototype's look re-skinned: card colour wash, larger tilted emoji, overshoot pop-ins, full-screen Mango, optional Fluent 3D emoji |
| Personality gained | Low–medium | Medium–high, concentrated on 4–5 moments | High, everywhere |
| Audit rows reversed | none | O10 and A14 partly (hero band, short stagger without overshoot), A16 (ink press beyond a fade) | G7, G10, A2, A14, DESIGN §11 "no bounce", possibly G11 |
| New dependency | none | none (inline SVG, CSS, React `ViewTransition`) | Fluent Emoji assets (MIT) or Lottie/Rive player (MIT) |
| Effort | S–M | M | L |
| Risk | Still feels generic | Illustration quality depends on who draws | Loses the iOS-native coherence the owner chose; heavier |

Why B: it keeps the owner's 2026-12-17 decision (system first, one loud thing per tab) and puts the brand where Apple's
own guidance says it belongs: in content and in rare, meaningful moments (payoffs, the first stamp, empty screens), with
motion that confirms rather than decorates. C's strongest idea, one emoji set that looks the same on every OS, is worth
a separate data decision later (see "Needs a PRD change").

### The illustration system (Direction B)

- **Style**: "passport ink". Line drawings at the Phosphor stroke weight scaled up (2.4 px at 200 px wide), round caps,
  one line colour (`--color-label`, or `--color-on-mango` on Mango) plus one spot fill (`--color-mango`) and one wash
  (`--color-tint-soft`). Flat, no gradients, no shadows, no tilt. Because every colour is a token, light and dark come free.
- **Subjects**: the act of eating and collecting, never a single cuisine's dish: a bowl with steam, a plate, a cup, utensils
  shown together (fork, spoon, chopsticks, an open hand for eating by hand), a passport spread, a stamp, a map fold, a
  shopping basket. Food identity stays in the data (emoji tile, flag, native name), so every culture keeps full size
  (§3.7) and no illustration special-cases a place.
- **Set (first cut, 6–8)**: welcome; empty Passport; Swipe "seen everything"; Today "nothing fits your rules" (paired with
  the words, never replacing them); reveal; Picks refreshed; offline / error; account deleted.
- **Who draws**: either the owner/a friend in Figma to a written brief (this section + mock B2), or a commissioned
  illustrator (work-for-hire, licence assigned to the project). Not AI-generated: provenance and consistency matter in a
  public portfolio repo. Each asset is a hand-cleaned SVG under 4 KB, `aria-hidden`, committed under
  `apps/web/src/ui/illustrations/` with a `SOURCE.md` row (author, date, licence).
- **Open sets considered**: OpenMoji (CC BY-SA 4.0: ShareAlike would bind our remixes), Fluent Emoji (MIT: good for C),
  Noto (Apache 2.0 images). None gives a matching illustration family; they are emoji, not scenes.

### The motion system (Directions A and B)

Rule: motion only on events, never on frequent interactions; loops only while loading; at most one expressive motion per
user action; every motion has a Reduce Motion end state that carries the same information.

| Name | Trigger | Motion | Proposed tokens | Reduce Motion | Haptic |
|---|---|---|---|---|---|
| `confirm` | Eat this | check draws on (stroke) + button fills Matcha | `--duration-confirm` 250 ms, `--ease-emphasized` | instant Matcha + check | success (30 ms on the web) |
| `stamp-in` | first My Taste visit after a new stamp | flag settles from scale 1.18 + fade, Mango ring draws on (500 ms) | `--duration-stamp` 400 ms, `--ease-emphasized` | 200 ms fade, ring complete | light, once |
| `badge-in` | tab dot appears | scale 0 → 1.25 → 1 | `--duration-base` 200 ms, `linear()` gentle spring | appears | none |
| `push` / `pop` | Recipe, lists, Passport, settings | slide 100 % / 30 % parallax via React `ViewTransition` | `--duration-sheet`, `--ease-sheet` | cross-fade `--duration-base` | none |
| `reveal` | onboarding reveal, Picks refreshed | up to 3 items rise 8 px + fade, 60 ms stagger | 250 ms, `--duration-stagger` 60 ms, `--ease-emphasized` | all shown at once | none |
| `steam` (B only) | reveal illustration | 3 wisps rise and fade, 2 runs then stop | 1.6 s, `--ease-standard` | static wisps | none |

Proposed new tokens: `--ease-emphasized: cubic-bezier(0.2, 0, 0, 1)`, `--ease-exit: cubic-bezier(0.4, 0, 1, 1)`,
`--duration-press: 100ms`, `--duration-confirm: 250ms`, `--duration-stamp: 400ms`, `--duration-stagger: 60ms`;
`--font-rounded: ui-rounded, -apple-system, system-ui, sans-serif` (display only: reveal title, identity name, level,
Picks refreshed title). Existing seven motions stay; this adds five (`confirm`, `stamp-in`, `badge-in`, `push/pop`,
`reveal`), which changes DESIGN §7's count and the §11 row "Animate only the seven motions" (owner decision).

## Recommendations (ranked by impact / effort)

| # | Screen | Change | Touches | Accessibility | How we judge it worked (criteria written now) | Size |
|---|---|---|---|---|---|---|
| 1 | Today, Recipe, Swipe detail, Want to try | `confirm` motion: Eat this → Matcha "Eating this" with a drawn check and success haptic (30 ms) | Builds C15 and §4.2 as spec'd; §7 haptic 30 ms; adds motion `confirm` | Matcha fill + check + word (never colour alone); `on-matcha` on `matcha` contrast already checked; Reduce Motion instant | In 5 hallway tests (friends, think-aloud), ≥ 4 say unprompted that the meal was logged before reading the toast; token check passes | S |
| 2 | My Taste, Passport | `stamp-in` on the first visit after a new stamp, plus light haptic | Builds A16 / AC-06-05 (fade) now; the ring draw-on goes beyond "fade" (**reverses A16 wording; owner**) | Spoken label unchanged; Reduce Motion fade only; runs once per stamp | e2e asserts the new stamp has one animation ≤ 500 ms and none under Reduce Motion; ≥ 4 of 5 testers point at the new stamp when asked "what changed?" | S |
| 3 | All pushed screens | `push` / `pop` with React `ViewTransition`, tab bar anchored | Builds §7 system-style push; no dependency (React 19.3.1) | Reduce Motion: cross-fade only (the Next.js guide's recipe zeroes durations; we keep a 200 ms fade) | No frame where both screens are blank (frame capture); Back gesture unaffected; e2e still green | M |
| 4 | Reveal, Picks refreshed | Mango hero band (top ~35 %), illustration, rounded display title, `reveal` stagger | **Reverses O10 and A14 partly** (owner); keeps option A (no overlay); §6.2, §6.6 | `on-mango` on `mango` 9.2:1; focus still moves to the title; stagger off under Reduce Motion | Owner picks it in a side-by-side with today's build; ≥ 4 of 5 testers describe the reveal with a feeling word ("fun", "me") rather than a neutral one | M |
| 5 | Empty and error states (Passport, Swipe out of cards, Today no picks, offline) | Ink illustrations replace the 48 px icon in ContentUnavailable | §5.12 (icon slot becomes "icon or illustration"); G12 unaffected (illustrations are not UI icons) | `aria-hidden`; words unchanged; contrast of line colour ≥ 3:1 (label on bg) | All 6–8 assets pass a light/dark screenshot review and the token check; each < 4 KB; no place-specific subject (review checklist) | M (drawing) |
| 6 | Tab bar | `badge-in` when the My Taste dot appears | N2 | Badge also announced (", new") as today; Reduce Motion: no scale | Visible in frame capture; no layout shift | S |
| 7 | Today card | Optional "wide tile": region-hue tile spans the card width (132 high, emoji 72) as the future photo slot | Keeps G10 in letter (hue only on the tile), changes §5.7 header row and §4.6 sizes | Emoji `aria-hidden`; name stays title-2, never truncated | Card height grows ≤ 70 px; owner prefers it in A/B screenshots; no text truncation at 200 % font | M |
| 8 | Display moments | `--font-rounded` for reveal title, identity name, level capsule, Picks refreshed title | G1 (system fonts kept; no download) | Same sizes and weights; falls back to SF where unsupported | Renders rounded in iOS Safari (device check); no change on other platforms | S |

Not recommended now: card colour wash (G10), tilts (G7), overshoot pop-ins on frequent screens (A2), the busy pot loader
(A20), the 3.4 s calculating overlay (A13): the measured prototype loops (5.5 s float, 6 s orbit, 0.9 s wobble) are the
kind of sustained motion Apple's guidance warns against.

## Proposed first wave (issues)

1. **Eat this: Matcha done state with drawn check and success haptic** (rec 1; C15, §4.2, §7; AC-02-23 unchanged). S.
2. **New stamp fade on My Taste and Passport** (rec 2, fade part only; A16, AC-06-05 as written). S.
3. **Push/pop transitions with React ViewTransition** (rec 3; §7). M.
4. **Motion tokens in DESIGN §4.5** (`--ease-emphasized`, `--ease-exit`, `--duration-confirm`, `--duration-stamp`,
   `--duration-stagger`, `--duration-press`) and §7 table update; docs + `tokens.css` + `token-map.json` in one PR so
   `check_tokens.mjs` stays green. S. *(Needs the owner's OK to raise the motion count.)*
5. **Illustration brief + first 3 assets** (empty Passport, Swipe out of cards, welcome): brief from this doc, SVG
   rules, `SOURCE.md`, ContentUnavailable accepts an illustration slot. M. *(Owner chooses who draws.)*
6. **Reveal and Picks refreshed hero band** (rec 4). M. *(Owner decision: reverses O10 / A14 partly.)*
7. **Tab badge pop** (rec 6). S.

## Needs a PRD change (not proposed for this round)

- A single cross-platform emoji set for dish tiles (e.g. Fluent Emoji, MIT) so dishes look the same on Android and
  Windows: changes how catalog imagery is stored and attributed (feature 11).
- Sound on Eat this or a stamp: no PRD defines sound.
- Animated mascot or character (Duolingo-style): no PRD defines a character, and it would need a Rive/Lottie dependency.
- Celebration on a level-up (Taster, Explorer...): AC-06-14 defines the level but no moment for reaching it.

## Accessibility checklist for every item above

- Reduce Motion: each named motion has an end state carrying the same information (table above); the global 1 ms rule
  in `globals.css` stays as the safety net.
- Contrast: new colour pairs only from existing tokens (`on-mango`/`mango` 9.2:1, `on-matcha`/`matcha`); illustration
  lines ≥ 3:1 against their background in both themes.
- VoiceOver: illustrations `aria-hidden`; no information only in motion or only in an illustration.
- Haptics: only on Eat this (success) and a new stamp (light), matching the HIG's "use consistently" and "avoid overusing".
