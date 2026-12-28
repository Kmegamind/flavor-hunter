# Flavor Hunter: design spec (v3, iOS-native look)

| | |
|---|---|
| Status | Draft for owner approval (Step 4 of the rebuild) |
| Date | 2026-12-17 |
| Updated | 2026-12-21: owner UI/UX decisions after the [UX review](research/2026-12-21-ux-review.md) and the [visual design review](research/2026-12-21-visual-design-review.md) (issue 223): direction B "Passport ink" with some of C's liveliness; motion (section 7), colour rules (4.2), heat mark, dish-form icons and the illustration pipeline (4.6), Swipe progress, Picks Refreshed, stamps. Each reversal is in `decisions.md` (owner 2026-12-21). |
| Replaces | design.md v2.1 (backup folder, reference only) |
| Inputs | [`design/prototype-audit.md`](design/prototype-audit.md) (146 approved rows), [`PRD.md`](PRD.md), [`features/`](features/), [`decisions.md`](decisions.md) |
| Code | Tokens: [`apps/web/src/app/tokens.css`](../apps/web/src/app/tokens.css) · map: [`design/token-map.json`](design/token-map.json) · check: [`design/check_tokens.mjs`](design/check_tokens.mjs) |

This is a **simplified iOS-native** spec for a mobile web app (Next.js, Tailwind CSS v4). It keeps every feature and
every piece of information the prototype has, and replaces its custom "sticker" look and decorative motion with
Apple Human Interface Guidelines patterns: system font, grouped lists, navigation bars with large titles, a tab bar,
sheets, 44 px touch targets and safe areas. The later SwiftUI app maps each component here to the named system control.

---

## 1. Source of truth (authority rule)

The audit deliberately changes the prototype's look, so authority is split three ways:

| Question | Wins | Where |
|---|---|---|
| **What is built** (screens, controls, features, states) | Feature PRDs, then the Scope table (section 2) | [`features/`](features/), section 2 |
| **What it shows and in which order** (content, copy, element order, states) | The prototype as rendered, through its screenshots, unless the audit or a PRD changed it | [`design/reference/light/`](design/reference/light/), [`design/reference/dark/`](design/reference/dark/) |
| **How it looks** (colour, type, spacing, radius, motion) | This document's tokens and component numbers, as implemented in `tokens.css` | sections 4 and 5 |

Rules that follow from this:
- **Brand colours are measured, not typed, except the accent.** The 15 tokens the audit keeps from the prototype (Ube,
  Chili, Matcha, Butterfly pea, diet tag colours, image-tile tint) must equal the prototype's **computed** values in
  [`design/prototype-tokens.json`](design/prototype-tokens.json), for light and dark. The check script enforces it.
  The accent (Hibiscus, `--color-accent`, 4.2) is chosen, not measured: it is not in the prototype (it replaces the
  prototype's Mango, owner 2026-12-26), so the script checks only its contrast pairs.
- **The prototype has no theme attribute at load**; it follows `prefers-color-scheme`. Both themes were measured.
  Never read a value from the prototype HTML file order.
- When this document and a reference screenshot disagree on looks, this document wins. When they disagree on content
  or order, the screenshot wins unless an audit row or AC says otherwise (each such change is cited below).
- When a feature PRD changes, this document, the token map and (if a look changes) the approved app screenshots are
  updated in the same pull request.

### How to look before building a screen (for people and AI agents)

1. Open the reference PNGs for the screen (light and dark). They are 390 px wide, 1x. An AI agent opens them with its
   image-reading tool; it does not guess from prose.
2. Read the screen's section here (section 6) and the component numbers it uses (section 5).
3. If a state is not captured, re-capture it from the prototype with [`design/capture_prototype.mjs`](design/capture_prototype.mjs)
   (the prototype lives in the backup folder, outside the repo; serve it and drive it in Chromium as the script header
   says). Do not read the prototype HTML as text: it is large and several CSS rules override earlier ones.
4. Build with tokens only. Then follow the visual PR gate (section 10).

## 2. Scope

### 2.1 Built in v1

| Area | Screens and states (section) | Feature |
|---|---|---|
| Account | Welcome, email sign-in, Privacy page, sign-in errors, account deleted (6.1) | 09 |
| Onboarding | Steps 1–4, saving, reveal, save error (6.2) | 01, 07 |
| Today | First open, loading, picks (Cook at home / Eat out), swapped, eating, empty, error, no-home notes (6.3) | 02, 04, 07, 08 |
| Recipe | Loading, recipe, adjusted, failed, unavailable (6.4) | 08, 07 |
| Swipe | Batch, dragging, first-batch edge labels, batch recap (5.8a), detail sheet, out of cards, save error (6.5) | 03 |
| Picks Refreshed | Sheet with an accent hero band and change lines; half-height sheet when steady; option A (6.6); opened by Done on the batch recap (5.8a, AC-03-33) | 03, 05 |
| Feedback | "How was it?" sheet, reasons step (6.7) | 04 |
| My Taste | Identity card, taste profile, rules row, My dishes lists, passport, error/cached (6.8) | 05, 06 |
| Pushed screens | My rules, List (Liked / Want to eat / Not for me), Passport, Settings, Account (6.9) | 05, 06, 09 |
| Shared | Toast, sheets, dialogs, menus, placeholders, empty/error views (section 5) | all |

Count: **18 screens** (the batch recap replaces the retired All flavors screen) and **7 overlay components** (dish
detail sheet, feedback sheet, Picks Refreshed sheet, card menu (also the recap's move menu), confirmation dialog, toast,
share sheet hand-off). The "What do these mean?" sheet and the swipe tip are retired (2026-12-23).

### 2.2 Specified only (built next round)

| Area | Section | Why |
|---|---|---|
| Group recommendations | 6.10 (placeholder) | decisions.md: full PRD now, build next round (feature 10) |

### 2.3 Deliberately not built (prototype elements dropped)

| Prototype element | Why | Audit rows |
|---|---|---|
| Restaurant layer: "Find a spot", "Find" on Liked rows, distance, open status, price band, under-$10 / within-15-min filters, Cheaper / Closer swaps, location prompts and states | Restaurant integration is a non-goal (decisions.md) | X1–X6, C17, T13 |
| "Calculating" overlay after Swipe and "Building your taste" overlay after onboarding | Owner chose option A (no interstitial); reconfirmed 2026-12-21: no full-screen "calculating" or "getting to know you" animation | A13, O9, section 10 of the audit |
| Cover screen emoji cloud, tilted badge, giant shadowed title, purple cover | Decoration; replaced by a plain Welcome (feature 09). Still out after the 2026-12-21 decisions: no purple cover, no floating emoji | O1, A1 |
| Sticker look: 2 px dark borders, hard offset shadows, dotted background, tilted elements, per-dish colour wash, sticker bounce | Decoration; the strongest non-iOS signal. Region colour returns only on the dish tile (4.6), never on the whole card | G5–G7, G10 |
| Full-screen Mango reveal and Picks Refreshed | Replaced by an accent hero band on the top of those two screens (4.2, owner 2026-12-21; the accent is Hibiscus since 2026-12-26) | O10, A14 (in part) |
| Card flip for swaps | Replaced by a cross-fade. The Swipe Had it turn is retired (2026-12-23). The Today card's Recipe is a card back again (Recipe + Tweak it; AC-02-29, AC-08-25; owner decision 2026-12-23, applied here 2026-12-25); its layout and motion are set in 5.7a and motion 14 (owner sign-off 2026-12-27; 02 open question 7 resolved). A Recipe opened from a Liked row stays a pushed screen (6.4) | C16, C21, R1, R11 |
| Centred busy loaders that cover content | Replaced by inline progress | T11, S11, R9, K9, A20 |
| Ledger accordions and "See all" inside them | Replaced by pushed list screens | M8, M11, A19 |
| Curious list and Curious outline stamps | Curious no longer exists (2026-12-23); lists are Liked / Want to eat / Not for me | D2, D3 |
| Web fonts (Bricolage Grotesque, Instrument Sans) | System font stack | G1 |
| Emoji used as UI icons | Line icons; emoji only for food and flags (the dish-form icons of 4.6 are food images, not UI icons) | G12, G13 |

## 3. Principles

1. **One loud thing per tab.** Today: the dish card. Swipe: the card deck. My Taste: the identity card. Everything else is a quiet system control.
2. **System first.** If iOS has a control for the job (segmented control, grouped list, sheet, menu, alert, stepper, search field), use its look and behaviour. Custom only where the product needs it: dish card, swipe deck, passport stamp, image tile.
3. **Colour has meaning.** Ube is the action colour and the accent (Hibiscus) means home, stamps and payoff (4.2.1 C1, C2). The Swipe action colours (Chili, Matcha, Butterfly pea; 5.8) mean Wouldn't order, Would order and Crave, everywhere. Region colour lives only on the dish tile, softened (4.6). No other decorative colour; the rules are in 4.2.
4. **Never colour alone.** Every coloured meaning also has an icon and a word (diet tags, action buttons, notes, heat).
5. **Explain like a food writer, never like a model.** No scores, percentages or model words on screen (section 9).
6. **Motion only when it informs, and only at key moments.** About twelve named motions (section 7), each a token with a Reduce Motion fallback. No infinite decorative loops; anything that fires every 10 cards stays at or under about 400 ms (owner 2026-12-21).
7. **Every culture at full size.** Native-script names with `lang`, no truncation of dish or place names inside a card, place names from the `places` table (AC-06-12).
8. **Personality in content, not in chrome** (direction B "Passport ink", owner 2026-12-21): dish-form icons on region-tinted tiles, heat chillies, the accent hero band, the stamp ring. Never the sticker look: no thick dark borders, hard shadows, tilts, dotted backgrounds, floating emoji or bounce.

## 4. Tokens

All values below live once in [`apps/web/src/app/tokens.css`](../apps/web/src/app/tokens.css) and are exposed to
Tailwind v4 through `@theme`. Tailwind's default palette, type scale, radii and shadows are removed (`initial`), so
`bg-red-500` or `text-4xl` do not exist; components use `bg-surface`, `text-label-secondary`, `text-body`,
`rounded-card`, `h-touch` and so on. Dark values override the same variables under `prefers-color-scheme: dark`.

Every row whose first cell is a token is checked by `check_tokens.mjs`: value here = `token-map.json` = `tokens.css`,
and P-marked rows = the prototype's computed value. Do not edit one without the others; run the check.

### 4.1 Colour: system (iOS semantic colours)

| Token | Light | Dark | iOS name / role |
|---|---|---|---|
| `--color-bg` | `#F2F2F7` | `#000000` | systemGroupedBackground. App background behind grouped lists and cards. |
| `--color-surface` | `#FFFFFF` | `#1C1C1E` | secondarySystemGroupedBackground. Cards, list groups, sheets, menus, dialogs. |
| `--color-surface-inset` | `#F2F2F7` | `#2C2C2E` | tertiarySystemGroupedBackground. Blocks inside a card (flavour rows, search field on a card). |
| `--color-label` | `#000000` | `#FFFFFF` | label. Primary text. |
| `--color-label-secondary` | `#6E6E73` | `#98989D` | secondaryLabel, opaque so it passes 4.5:1 on `bg` and `surface`. Meta lines, captions, placeholders. Never on tinted fills. |
| `--color-separator` | `rgba(60, 60, 67, 0.29)` | `rgba(84, 84, 88, 0.6)` | separator. Hairlines, grabber, empty stamp slots. |
| `--color-fill` | `rgba(118, 118, 128, 0.12)` | `rgba(118, 118, 128, 0.24)` | tertiarySystemFill. Segmented control track, search field, pressed row, off chips, placeholders, No impression button (5.8). |
| `--color-segment-selected` | `#FFFFFF` | `#636366` | Selected segment of a segmented control. |
| `--color-bar` | `rgba(249, 249, 249, 0.94)` | `rgba(29, 29, 29, 0.94)` | Bar material (tab bar, scrolled navigation bar, bottom action bar), with `--blur-bar`. |
| `--color-scrim` | `rgba(0, 0, 0, 0.4)` | `rgba(0, 0, 0, 0.6)` | Dimming behind sheets and dialogs. |
| `--color-toast-bg` | `#1C1C1E` | `#3A3A3C` | Toast background. |
| `--color-toast-label` | `#FFFFFF` | same | Toast text. |
| `--color-toast-action` | `#B9A2E6` | same | Toast Undo button (light Ube reads on the dark toast in both themes). |

### 4.2 Colour: brand (P = measured from the prototype; the accent is chosen, section 1)

| Token | Light | Dark | Prototype | Role |
|---|---|---|---|---|
| `--color-tint` | `#5B3A8C` | `#B9A2E6` | P `--brand` | Ube. App tint, for primary buttons and controls only (4.2.1): buttons, links, selected tab, checkmarks, toggles, focus ring. Not progress bars: every progress fill is `--color-label` (4.2.1; #231). |
| `--color-on-tint` | `#FFFFFF` | `#1C1714` | P `--on-brand` | Text and icons on a tint fill; also icons on Chili fills. |
| `--color-tint-soft` | `rgba(91, 58, 140, 0.12)` | `rgba(185, 162, 230, 0.16)` | P `--brand-12` | Bordered (tinted) buttons, "You loved this" tag. |
| `--color-tint-block` | `#5B3A8C` | same | (deep Ube, both themes) | Identity card fill (6.8), the one Ube block (4.2.1 C1). Deep Ube in dark mode too (owner 2026-12-26). |
| `--color-on-tint-block` | `#FFFFFF` | same | new | Text, capsules and progress fill on the identity card (4.2.1 C3). |
| `--color-on-tint-block-soft` | `rgba(255, 255, 255, 0.16)` | same | new | Identity card tags and level capsule (16 % on-tint mix, 4.2.1 C3). |
| `--color-on-tint-block-track` | `rgba(255, 255, 255, 0.24)` | same | new | Identity card progress track (24 % on-tint mix, 4.2.1 C3). |
| `--color-accent` | `#B4436C` | `#F2A0BE` | chosen (Hibiscus; not in the prototype) | The accent (Hibiscus, owner 2026-12-26; replaces the prototype's Mango). Fills only: Taste of home tag and segment dot, stamp ring, tab badge, hero band of the reveal and Picks Refreshed (4.2.1 C2). |
| `--color-on-accent` | `#FFFFFF` | `#3A0F22` | chosen | Text and icons on the accent. |
| `--color-chili` | `#E4572E` | `#FF7A52` | P `--heat` | Chili. Wouldn't order button fill, heat chillies (4.6). Icons and large shapes only. |
| `--color-chili-text` | `#B03A15` | `#FF8F6B` | P `--heat-text` | Chili text: "Wouldn't order" drag label, small heat text. |
| `--color-matcha` | `#8DB580` | `#A6CF98` | P `--fresh` | Matcha. Would order button fill, "Eating this" done state. |
| `--color-matcha-text` | `#3F6B34` | `#A6CF98` | P `--fresh-ink` | Matcha text: "Would order" drag and edge labels, Would order recap icon, Liked list icon. |
| `--color-on-matcha` | `#1E2E19` | same | (prototype `.act.like` ink) | Text and icons on Matcha. |
| `--color-pea` | `#3E7CB1` | `#7FB2DE` | P `--discover` | Butterfly pea. No current use: the Crave circle button moved to the card corner as a soft capsule (5.8, 2026-12-24); kept until removed. |
| `--color-on-pea` | `#FFFFFF` | `#1C1714` | P `--on-discover` | Icon on Butterfly pea (no current use, with `--color-pea`). |
| `--color-pea-text` | `#2F6A9E` | `#7FB2DE` | new (light darkened for 4.5:1) | "New for you" tag text; Crave star capsule content, "Crave" drag and edge labels, Crave stars in the recap, Liked list and taste-profile rows. |
| `--color-pea-soft` | `rgba(62, 124, 177, 0.12)` | `rgba(127, 178, 222, 0.16)` | new | "New for you" tag background; Crave star capsule fill. |
| `--color-ok-bg` | `#DDF3E4` | `#1F3B2A` | P `--ok-bg` | Diet tag "fits" background. |
| `--color-ok-text` | `#1E5A36` | `#BFE8CB` | P `--ok-ink` | Diet tag "fits" text. |
| `--color-warn-bg` | `#FFE6D9` | `#4A2A1E` | P `--warn-bg` | Diet tag "contains / ask" background, safety notes. |
| `--color-warn-text` | `#8A2D0B` | `#FFC9B0` | P `--warn-ink` | Diet tag "contains / ask" text and warning icon. |
| `--color-destructive` | `var(--color-chili-text)` | | alias | Destructive text (menu "Not for me", Delete account, Remove). Swipe-action fill with `--color-surface` text. |

Contrast (checked in both themes by the script, WCAG 2.2 AA): all text pairs at least 4.5:1, icon and shape pairs at
least 3:1. The 38 pairs are listed in `token-map.json` under `contrast`. Example results: `label-secondary` on `bg`
4.54 (light), `pea-text` on `pea-soft` 4.93, `on-accent` on `accent` 5.30 (light) / 8.30 (dark), `toast-action` on
`toast-bg` 5.07 (dark). Accent pairs, both themes: text on the accent (Taste of home tag, hero band icon and title)
4.5:1; the Taste of home segment dot on the segmented-control track (`--color-fill` over `--color-bg`), the stamp and
Stamped-line ring on `--color-surface`, and the tab badge on the tab bar (`--color-bar` over `--color-bg`) 3:1. The
lowest accent pair is the segment dot in light, 4.15:1.

#### 4.2.1 Colour rules (owner 2026-12-21; accent and C1-C4 owner 2026-12-26)

The reviews found the brand only at control scale and the payoff screens plain (visual review "Summary" 5 and 7, gap
inventory rows Reveal and Picks refreshed). The owner chose to bring brand colour back into content, with these rules.
The accent is Hibiscus (`--color-accent`, 4.2; owner 2026-12-26), which replaces the prototype's Mango everywhere.

1. **No purple cover and no full-screen accent.** The Welcome stays plain (6.1). The reveal (6.2) and Picks Refreshed (6.6)
   are not accent screens.
2. **Accent hero band.** The accent appears as a large area only as the hero band at the top of the reveal and Picks
   Refreshed: `--color-accent` fill from the top edge (under the status bar) to about 35 % of the viewport height,
   holding the screen's icon and title in `--color-on-accent` (5.30:1 light, 8.30:1 dark). Below the band the screen is
   `--color-bg` / `--color-surface` as usual. This reverses audit O10 and A14 in part (they asked for the system
   background); the A14 pop-ins stay removed. What may sit on the band, and next to it: C3 and C4.
3. **Ube is the action colour; the accent means home, stamps and payoff:** rules C1 and C2 below.
4. **Ube and the accent never meet:** rules C3 and C4 below.
5. **Region colour on the dish tile only**, softened (4.6). Never a whole-card wash (G10 holds).
6. **Every new pairing passes the contrast check** (`token-map.json` `contrast`, both themes: text 4.5:1, shapes 3:1) and
   uses existing tokens or the new tokens listed here. New colour token proposed: `--color-accent-text`, for
   accent-coloured text if a PR ever needs it (C2); its light and dark values are chosen against the Hibiscus accent and
   contrast-checked in the PR that first uses it. It is added to `tokens.css`, `token-map.json` and the table above in
   that PR, never before (the token check fails on a documented token the code lacks).
7. **Display face (not decided; owner UI sign-off batch, decisions 2026-12-26, #234).** Proposal, to be shown to the
   owner as screenshots next to the plain system face; nothing ships until the owner picks. Big moments only (reveal title, Picks Refreshed title, identity name)
   use a rounded system face: proposed token `--font-rounded`: `ui-rounded, -apple-system, BlinkMacSystemFont,
   system-ui, sans-serif`. No download (G1 holds); browsers without `ui-rounded` fall back to the normal system face.
   Same sizes and weights as the text style it replaces.

Brand colour roles C1-C4 (owner 2026-12-26; they replace the former text of rules 3 and 4). Guards:
`apps/web/src/design/colour-rules.test.ts` (C1, C2: every full-strength Ube and accent class has a listed role) and
`apps/web/src/features/my-taste/identity-card-colours.test.tsx` (C3 on the identity card).

- **C1. Ube is the action colour.** `--color-tint` at full strength is used only for controls: buttons, links, the
  selected tab, toggles, selection checkmarks and the focus ring. It is never used for content marks (dots, notes,
  captions, badges, bullets, progress fills); those use `--color-label` or `--color-label-secondary` (the flavour dots,
  5.7, and the Swipe progress, 5.8, approved by owner 2026-12-24). The `--color-tint-soft` wash on tags stays (not full
  saturation). The one exception is the **identity card** (6.8), the only Ube block in the app, because the whole card
  is the Share button: it uses `--color-tint-block`, deep Ube in both themes, not `--color-tint`.
- **C2. The accent means home, stamps and payoff.** The accent appears only as (a) a small fill or ring mark, at most
  24 px high, on `--color-bg`, `--color-surface` or a system control track: the Taste of home tag (5.6), the segment dot
  (5.3), the tab badge (5.1), the stamp and Stamped-line rings (5.14, 5.7); and (b) the hero band of the reveal and
  Picks Refreshed (rule 2). The accent is not a text colour: text and icons on the accent use `--color-on-accent`;
  accent-coloured text, if ever needed, uses `--color-accent-text` (rule 6).
- **C3. The accent never sits on an Ube block, and Ube never sits on the accent.** On the identity card only
  `--color-on-tint-block` and its two mixes are used: tags and the level capsule on `--color-on-tint-block-soft` (16 %),
  the progress track `--color-on-tint-block-track` (24 %), the progress fill `--color-on-tint-block`. No accent, Chili,
  Matcha, Butterfly pea or region colour sits on or touches the card. On the accent band only `--color-on-accent` is
  used; no Ube fill or Ube text sits on or touches it. The stamp count badge next to the accent ring uses
  `--color-label` fill with `--color-surface` text (5.14; approved by owner 2026-12-24).
- **C4. One brand block per screen.** A screen or sheet shows at most one large brand area: the identity card (My Taste)
  or the accent band (reveal, Picks Refreshed), never both. On the payoff screens Ube controls sit only below the band,
  on `--color-bg` / `--color-surface`: the Prominent button is in the bottom bar, never on the band.

### 4.3 Typography

Font stack (no web font download):

| Token | Value |
|---|---|
| `--font-sans` | `-apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji"` |

Native scripts fall back to the system's fonts (PingFang, Hiragino, Apple SD Gothic, Noto). Letter-spacing is **0**
everywhere: Safari already applies SF optical tracking to `-apple-system`; adding Apple's tracking values would double it.

Apple text styles only. Sizes are in rem so browser font scaling applies (Dynamic Type later in SwiftUI).
Tailwind class = `text-` + the name after `--text-` (sets size, line height and, where given, weight).

| Token | Size | Line height | Weight | px | Use |
|---|---|---|---|---|---|
| `--text-large-title` | `2.125rem` | `2.5625rem` | `700` | 34 / 41 | Screen large titles; identity-card name is title-1 |
| `--text-title-1` | `1.75rem` | `2.125rem` | `700` | 28 / 34 | Identity name, Picks Refreshed title, reveal title, swipe card name |
| `--text-title-2` | `1.375rem` | `1.75rem` | `700` | 22 / 28 | Dish name on Today card and detail sheet, sheet titles |
| `--text-title-3` | `1.25rem` | `1.5625rem` | `600` | 20 / 25 | Section headers ("Your picks", "Taste profile"), empty-state titles |
| `--text-headline` | `1.0625rem` | `1.375rem` | `600` | 17 / 22 | Buttons, inline navigation title, row titles that need weight, "Why this" lead-in |
| `--text-body` | `1.0625rem` | `1.375rem` | 400 | 17 / 22 | Descriptions, reasons, list row titles, text fields |
| `--text-callout` | `1rem` | `1.3125rem` | 400 | 16 / 21 | Recipe steps |
| `--text-subheadline` | `0.9375rem` | `1.25rem` | 400 | 15 / 20 | Segmented control labels, chips, native-script name, toast text, empty-state message |
| `--text-footnote` | `0.8125rem` | `1.125rem` | 400 | 13 / 18 | Origin line, meta line, helper lines, list subtitles, section footers, form section headers |
| `--text-caption-1` | `0.75rem` | `1rem` | 400 | 12 / 16 | Tags, band end labels, action-button labels, flavour notes |
| `--text-caption-2` | `0.6875rem` | `0.8125rem` | 400 | 11 / 13 | Tab bar labels, stamp names, count badges |

Weights: 400 regular, 500 medium (tab bar labels only), 600 semibold, 700 bold. Sentence case everywhere; no all-caps labels.

### 4.4 Spacing and sizes

4 px grid: Tailwind's numeric spacing is set to `--spacing` = 4px, so `p-4` = 16 px, `gap-2` = 8 px. Allowed steps:
4, 8, 12, 16, 20, 24, 32, 40, 48, plus 2 and 6 for tight inner gaps (segmented track padding, tab item, tag rows).
Named sizes:

| Token | Value | Use |
|---|---|---|
| `--spacing` | `4px` | Grid unit for numeric utilities |
| `--spacing-margin` | `16px` | Screen side margin and card inner padding (`px-margin`) |
| `--spacing-hairline` | `0.5px` | Separators, bar top edge |
| `--spacing-touch` | `44px` | Minimum touch target in both directions; list row minimum height |
| `--spacing-icon` | `24px` | Tab bar and bar-button icons (inline icons are `1em`) |
| `--spacing-navbar` | `44px` | Navigation bar height (inline state), below the top safe area |
| `--spacing-tabbar` | `49px` | Tab bar height, plus the bottom safe area |
| `--spacing-button` | `50px` | Large buttons (prominent, bordered, Eat this, feedback answers) and the ⋯ circle on a card |
| `--spacing-control` | `32px` | Segmented controls, chips, small buttons (hit area still 44) |
| `--spacing-tile-sm` | `40px` | Image tile in list rows and favourites rows |
| `--spacing-tile-md` | `64px` | Image tile on the detail sheet (the Today card uses the wide tile, 4.6) |
| `--spacing-tile-lg` | `120px` | Image tile on the swipe card (80 when the viewport is under 700 px high); height of the Today card's wide tile (4.6, AC-02-38) |
| `--spacing-stamp` | `72px` | Passport stamp diameter |
| `--spacing-action` | `60px` | Wouldn't order and Would order buttons |
| `--spacing-action-sm` | `52px` | No impression button (bottom centre; Crave moved to the card corner, 5.8) |
| `--spacing-track` | `6px` | Progress bars (the tolerance track is retired) |
| `--spacing-band` | `12px` | Unused: tolerance bands retired 2026-12-23; token kept until removed |
| `--spacing-marker` | `16px` | Sweet-spot marker diameter |
| `--spacing-menu` | `250px` | Context menu width |
| `--spacing-alert` | `270px` | Confirmation dialog width |
| `--spacing-readable` | `480px` | Max content width on wide screens (content centred; tab bar items centred in this width) |

Vertical rhythm: 8 between a section header and its group, 32 between sections, 16 between cards, 12 between blocks
inside a card, 4 between a title and its subtitle.

### 4.5 Shape, elevation, motion

| Token | Value | Use |
|---|---|---|
| `--radius-control` | `10px` | Fields, search field, segmented track (inner segment `calc(var(--radius-control) - 2px)`), image tiles, placeholders |
| `--radius-card` | `16px` | Cards, list groups, sheets (top corners), menus, dialogs, toasts |
| `--radius-capsule` | `9999px` | Buttons, chips, tags, progress bars, tracks, bands; circles (stamps, action buttons, marker) |
| `--shadow-float` | `0 8px 24px rgba(0, 0, 0, 0.12)` | `0 8px 24px rgba(0, 0, 0, 0.5)` |
| `--blur-bar` | `20px` | Backdrop blur behind `--color-bar` |
| `--ease-standard` | `cubic-bezier(0.25, 0.1, 0.25, 1)` | Fades, cross-fades, fills, fly-off, band slide, card flip (motion 14) |
| `--ease-sheet` | `cubic-bezier(0.32, 0.72, 0, 1)` | Sheet present/dismiss, spring-back of a released card |
| `--duration-fast` | `150ms` | Progress segment fill, pressed states |
| `--duration-base` | `200ms` | Fades, cross-fades, toast in/out, new stamp fade |
| `--duration-swipe` | `250ms` | Card fly-off |
| `--duration-spring` | `300ms` | Card spring-back |
| `--duration-sheet` | `350ms` | Sheet present/dismiss; card flip (motion 14, half each way) |
| `--duration-band` | `600ms` | Unused: tolerance bands retired 2026-12-23; token kept until removed |
| `--duration-toast` | `5000ms` | Toast visible time (Undo window, AC-02-23) |
| `--ease-emphasized` | `cubic-bezier(0.2, 0, 0, 1)` | Fast start, soft landing: Eat this check draw-on, new stamp ring, stamp press |
| `--duration-confirm` | `300ms` | Eat this checkmark draw-on (motion 9 `confirm`) |
| `--duration-stamp` | `450ms` | New stamp ring draw-on (motion 10 `stamp-in`) |
| `--duration-press` | `400ms` | Stamp press on the Today card's Stamped line (motion 11 `stamp-press`, AC-06-18) |

`--shadow-float` (light / dark values in the row) is the only shadow, used only by floating things: the top swipe card, the
toast, menus and a lifted recap row (5.8a). Cards, buttons and list groups have no border and no shadow. Sheets have no shadow (the scrim separates them).

The motion tokens the 2026-12-21 decisions add (section 7; `--duration-refresh` is dropped with the band move) are all
in this table, `tokens.css` and `token-map.json`; `--duration-press` came last (issue 230).

### 4.6 Image tile, dish visuals and heat

A dish shows one picture in a rounded-square tile tinted by the dish's cuisine region. What the picture is, in order:
an **approved illustration** (step 2 below) when the dish has one; else its **dish-form icon** (step 1); else, until
`eat_format` is published, today's food emoji; else a generic plate icon. Picture size = 55 % of the tile's shorter
side, upright, no shadow, `aria-hidden` (the dish name says what it is).

**Tile colour (softened region colour; owner 2026-12-21).** The hue comes from data (`--tile-hue`, a number 0–359 set
inline per dish); saturation and lightness are tokens, which keep it soft:
`background: hsl(var(--tile-hue) var(--tile-saturation) var(--tile-lightness))`. The hue is the dish's **cuisine
region's** hue, kept as catalog data (one hue per region in a pipeline seed, published with the catalog), so dishes of
one region share a colour; data source, tests and the fallback for dishes with no region hue: AC-11-41. No component picks a
hue for a particular region. The colour stays on the tile only: never a whole-card wash (G10). Contrast does not apply to the tile
(no text on it).

| Token | Light | Dark | Prototype |
|---|---|---|---|
| `--tile-saturation` | `92%` | `24%` | P `--ts` |
| `--tile-lightness` | `95%` | `17%` | P `--tl` |

**Tile sizes.** `--spacing-tile-sm` in list rows; `--spacing-tile-lg` on the Swipe card; on the Today card a **wide tile**:
full card width, `--spacing-tile-lg` high, the slot where a dish image goes later (5.7). The flag is never drawn alone on
a tile: the place mark and name stay together in the origin line beside or under the tile (5.15, AC-06-12).

**Step 1: dish-form icons** (owner 2026-12-21; mapping signed off by the owner 2026-12-24 on issue 233, closed 2026-12-26 as a duplicate of issue 285, which builds it; AC-02-38). Each
dish's icon keys on its `eat_format` (14 values, from the one relabel run; frozen field list, AC-11-42), with a dbt
`accepted_values` test on the same 14 values (feature 11); the separate `dish_form` LLM draft is retired (AC-11-39).
Each value maps to one **Microsoft Fluent Emoji** image (MIT licence, "Copyright (c) Microsoft Corporation";
[repo](https://github.com/microsoft/fluentui-emoji)), so a dish looks the same on iPhone, Android and Windows. Style:
Fluent "Flat" SVG (small, calm), from the repo folder `assets/<Asset name>/Flat/`; the files are vendored with the
licence and a `SOURCE.md` row, no npm package. A value describes how the dish is eaten, never its place; no icon is tied
to a country (`skewer_handheld` uses Oden, the standard skewer emoji, for every skewer or handheld dish).

| `eat_format` | Meaning | Fluent asset | File |
|---|---|---|---|
| `rice_plate` | Rice served under or beside a topping in one portion (curry rice, katsudon, Hainanese chicken rice) | Curry rice | `curry_rice_flat.svg` |
| `rice_cooked_in` | Rice cooked together with the other ingredients (paella, biryani, clay pot rice, fried rice) | Cooked rice | `cooked_rice_flat.svg` |
| `noodle_soup` | Noodles in broth (ramen, pho) | Steaming bowl | `steaming_bowl_flat.svg` |
| `noodles_tossed` | Noodles with sauce, no broth (dan dan, pad thai) | Spaghetti | `spaghetti_flat.svg` |
| `soup_stew_bowl` | A soup, stew or curry eaten from a bowl, no noodles | Pot of food | `pot_of_food_flat.svg` |
| `wrap_bread` | Filling in or on bread or a flatbread, eaten by hand (wraps, tacos, sandwiches, topped flatbreads) | Stuffed flatbread | `stuffed_flatbread_flat.svg` |
| `dumpling_bun` | Filled dough parcels, steamed, boiled or fried (jiaozi, gyoza, bao, momo) | Dumpling | `dumpling_flat.svg` |
| `shared_pot` | A pot the table cooks from or shares, diner-assembled (hot pot, mala xiang guo) | Fondue | `fondue_flat.svg` |
| `pancake` | A batter or dough pancake, including street crepes (jianbing, okonomiyaki, dosa) | Pancakes | `pancakes_flat.svg` |
| `rice_roll` | Rice shaped into a roll or ball (gimbap, maki, onigiri) | Sushi | `sushi_flat.svg` |
| `skewer_handheld` | Food on a stick or eaten by hand as one piece (skewers, street snacks) | Oden | `oden_flat.svg` |
| `salad` | A cold or room-temperature salad as the dish | Green salad | `green_salad_flat.svg` |
| `plate` | A main on a plate; rice or bread, if any, is a side (kung pao chicken, steak frites) | Fork and knife with plate | `fork_and_knife_with_plate_flat.svg` |
| `porridge` | Rice or grain cooked soft into a porridge (congee, jook) | Bowl with spoon | `bowl_with_spoon_flat.svg` |

**Fallback order** (AC-02-38): an approved illustration (step 2), else the icon of the dish's `eat_format` above, else
(until `eat_format` is published) today's food emoji, else the plate icon (Fork and knife with plate). `eat_format` has
no dessert or bread value (Today recommends main dishes, product rule 1), so desserts (cakes, puddings, frozen sweets,
small sweets) and plain breads and pastries take the plate icon. The earlier ~31-form list (2026-12-21) is retired;
its icons with no `eat_format` value (for example shortcake, ice cream, croissant, cut of meat) are not vendored.

**Step 2: approved-only AI illustrations** (owner 2026-12-21; AC-11-40). The owner generates dish pictures with an
image model (about 5 a day) and approves each one. The app side is an asset pipeline, built after the style test (step order below):
- **Asset table** `dish_images`: `dish_id`, image path, `model`, `prompt_version`, `status` (`draft` / `approved` /
  `rejected`), `approved_by` (a role name such as `owner`, never an email), `approved_at`, plus `created_at` and a review
  note. At most one approved image per dish. Catalog-table rules apply (read-only to the app). The image files are
  stored in Supabase Storage; the image path points there (owner decision 2026-12-24).
- **Only `approved` images display.** Any other dish falls back to its dish-form icon. A rejected or withdrawn image
  disappears on the next publish.
- **Review checklist** (all must pass before `approved`): the main ingredients shown match the dish's
  `flavour_grammar`; nothing conflicts with its dietary statuses (no meat in a vegetarian dish, no visible shellfish in a
  dish marked shellfish-free, and so on); no cultural stereotype (no people, costumes, landmarks); no text, flags, maps
  or national symbols (place marks come only from the places table); checked against a real photo (for example on
  Wikimedia Commons) for plausibility.
- **Style prompt** in a versioned document (`docs/design/illustration-style.md`, `v1`, `v2`...); every image stores the
  prompt version it was made with.
- **Step order** (owner decision 2026-12-26, #237): (1) **style test**: 3 dishes, each drawn as an illustration and as
  a realistic image; the owner chooses (leaning illustration, so a picture never passes for a photo of the real plate).
  (2) Only after the owner approves the style: the `dish_images` table (AC-11-40), its live migration (owner-run) and the
  display path. Until then the dish-form icon fallback (step 1) is all that ships.
- **Order of work** once the table exists: dishes by how often they are recommended (count of the dish in
  `picks_shown` and Swipe batches), most frequent first.
- Empty-state illustrations (5.12) use the same pipeline later, after dish images (default).

**Heat mark** (owner 2026-12-21; AC-02-37). Dish cards (Today card, Swipe card, detail sheet) show the dish's heat as
0–3 small chili icons (the line icon of onboarding step 4, `--color-chili`, `1em` of the line it sits on): at the start
of the meta line on the Today card and detail sheet (5.7), next to the flavour words on the Swipe card (5.8; owner
decision 2026-12-24). It reads the catalog's `chili_heat`, the same per-dish value the heat-setting filter compares with
the level's ceiling (the dish's "chili heat" in 07, AC-07-10), never a second or derived heat value, so the mark never
disagrees with what is filtered (owner decision 2026-12-24). `chili_heat` is among the most self-consistent LLM labels (Krippendorff's alpha 0.928, 95 % CI 0.896–0.953, [LLM self-consistency study](research/2026-12-18-llm-self-consistency.md)). The cut points between 0, 1, 2 and 3 are
configuration, not code: key `display.heatGlyphCuts` in `data/seed/engine_config.json` (published to `engine_config`;
provisional `[0.2, 0.45, 0.7]`, set from the catalog's distribution and checked against the heat-ceiling levels of
feature 07 in the issue). Level 0 shows nothing. The icons are `aria-hidden`; the mark reads as text: "Mild heat",
"Medium heat", "Hot". This shows an attribute of the dish; it is not a control, cannot be dragged or edited, so it does
not break product rule 3 (no sliders, no editable taste numbers).

## 5. Components

Each component names its iOS counterpart (for the SwiftUI app) and the audit rows it implements. Sizes are CSS px.
Every interactive element has a 44 × 44 minimum hit area (`--spacing-touch`), a visible `:focus-visible` ring
(3 px `--color-tint`, offset 2), and an accessible name. Pressed state: `--color-fill` overlay on rows; opacity 0.7 on buttons.
Disabled: `--color-fill` background and `--color-label-secondary` text, `aria-disabled`.

### 5.1 App shell

**Tab bar** (UITabBar; N1, N2). Fixed bottom, height `--spacing-tabbar` + `env(safe-area-inset-bottom)`, background
`--color-bar` + `backdrop-blur-bar`, top hairline `--color-separator`. Three equal items: Today (fork.knife), Swipe
(rectangle.stack), My Taste (person.crop.circle). Item: icon `--spacing-icon` above label (caption-2, weight 500), gap 2;
selected = `--color-tint` and filled icon variant; unselected = `--color-label-secondary`, outline icon. No pill, no
border. `aria-current="page"` on the selected tab. **Badge** (N2, AC-03-19, AC-05-24, AC-06-05): an 8 px `--color-accent` dot at
the icon's top-trailing corner, no number; the tab's accessible name gains ", new". When the dot appears it plays
`badge-in` if the owner picks it (section 7 motion 12, not decided, #234). Hidden during onboarding and on
pushed screens that have a bottom action bar (Recipe).

**Navigation bar** (UINavigationBar with large title; N3, N4). At scroll top: transparent background, large title
(large-title, `--color-label`) on its own row, left-aligned to the margin, 8 below the bar row. After the large title
scrolls under the bar: inline title (headline, centred) fades in (`--duration-base`), background becomes `--color-bar`
+ blur + bottom hairline. Bar row height `--spacing-navbar` below `env(safe-area-inset-top)`. Bar buttons: text in
body/`--color-tint` or icon `--spacing-icon`, 44 × 44 target, margin 16 from the edge. Back button (pushed screens):
chevron.left + previous screen's title (body, tint), max 12 characters else "Back". Pushed screens use an inline title
unless stated otherwise.

**Safe areas.** Top inset is padded by the navigation bar, bottom inset by the tab bar or bottom action bar,
left/right insets by the screen margin (`max(var(--spacing-margin), env(safe-area-inset-left))`). The app shell owns
the insets; when the shell is built, the body-level padding in `globals.css` moves into it.

**Bottom action bar** (UIToolbar; R8, onboarding). Fixed bottom; padding 8 16 + bottom safe area; `--color-bar` +
blur + top hairline; holds one large button full width, or a large button plus a plain button stacked (gap 4).

**Width.** Designed for 375–430 px (PRD). From 600 px up, content is centred in `--spacing-readable`; bars stay full width.

### 5.2 Buttons

| Variant | iOS | Size | Look |
|---|---|---|---|
| Prominent | `.borderedProminent`, large | height `--spacing-button`, padding 0 20, capsule | `--color-tint` fill, headline `--color-on-tint` |
| Bordered | `.bordered`, large | same | `--color-tint-soft` fill, headline `--color-tint` |
| Bordered small | `.bordered`, small | height `--spacing-control`, padding 0 12, capsule, 44 hit area | `--color-tint-soft` fill, subheadline 600 `--color-tint` |
| Plain | `.plain` | text only, 44 hit area | body (or subheadline) `--color-tint`; destructive = `--color-destructive` |
| Circle icon | bordered, circle | `--spacing-button` square, capsule | `--color-tint-soft` fill, `--color-tint` icon 20 px |

Eat this (C15, AC-02-23): Prominent, label "Eat this". Done state for the rest of the local day: `--color-matcha` fill,
`--color-on-matcha` checkmark + "Eating this", `aria-disabled="true"` (built, issue 219). While saving: disabled
"Eating this" without the Matcha fill; failure returns it to "Eat this" (AC-02-25). When the done state appears after a
tap, the checkmark **draws on** (motion `confirm`, section 7); a dish already eaten earlier today shows it complete.
On the Today card the done state adds the "Stamped · {place}" line (5.7 item 8, AC-02-35). Haptics are silent on iPhone
Safari (no Vibration API), so the fill, the check and the line must carry the confirmation on their own.
One prominent button per view.

### 5.3 Segmented control

UISegmentedControl (T1, T7, O7). Height `--spacing-control`, track `--color-fill`, radius `--radius-control`, padding 2.
Selected segment: `--color-segment-selected`, radius `calc(var(--radius-control) - 2px)`, subheadline 600 `--color-label`.
Unselected: subheadline 400 `--color-label`, no background. Separators between unselected segments: hairline
`--color-separator`, 16 high. Selection moves with a `--duration-base` slide (instant under Reduce Motion). Semantics:
`role="radiogroup"` with `role="radio"` segments; arrow keys move selection.

Taste of home marker (AC-02-10): an 8 px `--color-accent` dot after the label of the segment that holds the Taste of home pick when
that segment is **not** selected; accessible text "has your taste of home pick" appended to the segment name.

### 5.4 Grouped list (inset grouped)

UITableView `.insetGrouped` / SwiftUI `List` with `.insetGrouped` (O3, O6, O7, M4, M7, M8, R5, K11).
- Group: `--color-surface`, `--radius-card`, side margins `--spacing-margin`, no border or shadow.
- Row: min height `--spacing-touch` (56 when it has a `tile-sm`), padding 12 16, title body `--color-label`,
  optional subtitle footnote `--color-label-secondary` (gap 2). Leading image tile `tile-sm` (gap 12) or icon 20 px.
  Trailing: value (body, secondary), checkmark (tint, single/multi select), chevron.right (14 px, secondary) for push,
  a small bordered button, or a plain text button.
- Separator: hairline `--color-separator`, inset from the leading edge to the text (16, or 16 + 40 + 12 with a tile); none after the last row.
- Section header, form style: footnote `--color-label-secondary`, sentence case, padding 0 16 6 (aligned with row text).
- Section header, prominent (My Taste, Today, Passport): title-3 `--color-label`, padding 0 4 8 relative to the group, optional trailing plain button ("See all").
- Section footer: footnote secondary, padding 6 16 0.
- Selection rows: multi-select (rules, home place list: AC-01-07, AC-05-32; corrected 2026-12-26, #288) and single-select (heat) show a trailing checkmark when on; `role="checkbox"` / `role="radio"` with `aria-checked`; the whole row toggles.
- Swipe actions (Remove): trailing action 80 wide, `--color-destructive` fill, `--color-surface` text; always duplicated by a visible control or Edit mode (AC-01-11, AC-05-19).

### 5.5 Text and search fields

- Text field in a row: body, placeholder in `--color-label-secondary`, no border, clear button when non-empty.
- Search field (UISearchBar): height 36, `--color-fill`, `--radius-control`, magnifying-glass icon 16 secondary, padding 0 8, body text, placeholder secondary, Cancel plain button appears on focus. On a `--color-surface` card it uses `--color-surface-inset`.
- Token field (skip ingredients, applied recipe changes): removable chips (5.6) wrap below the field; each chip's remove button is named "Remove {term}".
- Inline error: footnote `--color-destructive` with an exclamation icon, under the field; `aria-describedby` links it.

### 5.6 Chips and tags

| Kind | Size | Look | Used for |
|---|---|---|---|
| Action chip (bordered small button) | height 32, padding 0 12, capsule | `--color-tint-soft`, subheadline 600 tint | Swap chips (C19), recipe quick chips (R4) |
| Toggle chip | same | off: `--color-fill`, label text; on: `--color-tint` fill, `--color-on-tint` text + leading checkmark | Feedback reasons (K10) and recap reason chips (5.8a), except the two picker chips (AC-12-05); skip tokens, "+ Want to eat" chip (5.8a), Want to eat list filter (6.9) |
| Context tag | height 24, padding 0 8, capsule, caption-1 600, leading icon 12 | Taste of home: `--color-accent` / `--color-on-accent`, house icon. You loved this: `--color-tint-soft` / `--color-tint`, heart icon. New for you: `--color-pea-soft` / `--color-pea-text`, sparkle icon | Card tag (C3, AC-02-14, AC-02-17) |
| Diet tag | height 24, padding 0 8, capsule, caption-1 600, leading symbol | Fits: `--color-ok-bg` / `--color-ok-text` + checkmark ("No dairy"; never "...-free", owner 2026-12-19). Contains / ask: `--color-warn-bg` / `--color-warn-text` + warning ("Has meat", "Ask without the meat"). Unknown: `--color-fill` / label secondary + question mark | C13, AC-07-14 |
| Flavour word tag | height 24, padding 0 8, capsule, caption-1, `--color-fill` / label | Favourites rows and swipe card flavour words (AC-01-11, AC-03-06) |

Tags are never tilted, never bordered. Only one context tag per card, in the priority order of AC-02-14.

### 5.7 Dish card (Today) and dish detail

Custom view (C1–C22, AC-02-14). Container: `--color-surface`, `--radius-card`, padding 16, no border or shadow, full
width inside the screen margin; 16 between cards. Order top to bottom, gaps 12 unless noted:

1. **Header**: the wide image tile (4.6: full width, `--spacing-tile-lg` high, radius control; AC-02-38), then
   (gap 12) the origin line, footnote secondary "{flag} {place}" (`aria-label="Origin: {place}"`), and the context tag
   4 below it.
2. **Dish name**: title-2, wraps, never truncated. **Native name** (when known) 2 below: subheadline secondary with `lang`.
   **Version line** (only when AC-02-14 shows it; which concepts count: AC-11-59; coordinator default 2026-12-27,
   pending owner UI sign-off, #300): 2 below the native name (or the name), the `variant_label` in subheadline 600
   `--color-label`, then 2 below it the `version_note` in footnote `--color-label-secondary`; both wrap and are never
   truncated; a missing part draws no element and leaves no gap. Plain text, read in order after the names.
3. **Description**: body, max 3 lines (line clamp; full text in the detail sheet).
4. **Meta line**: footnote secondary; it starts with the heat mark (0–3 chili icons, 4.6, AC-02-37; nothing at level 0),
   then items with leading icons (clock, basket, fork): Cook "35 min · Easy" or "5 key ingredients · Easy"
   (AC-02-15); Eat out "Easy to find" / "Findable" / "Harder to find", omitted when empty (AC-02-16). No distance, price, open status.
5. **Why this**: body; "Why this" in headline weight as a run-in lead, then the reason. No box. The AI reason replaces the
   template with a `--duration-base` cross-fade inside a block whose height may only grow; buttons below never jump up (AC-02-18).
   A 16 px inline spinner may sit after the lead-in while the AI reason loads; nothing covers the card.
6. **Flavour rows** (max 3; C11): block on `--color-surface-inset`, radius control, padding 8 12. Row (height 28): name
   subheadline, five 8 px dots (gap 4; filled `--color-label`, 4.2.1 C1; empty `--color-fill`). No note after the dots: there is no personal sweet spot to compare with (AC-02-14, AC-12-03;
   the "just right" / "bolder than usual" notes were removed 2026-12-25, owner decision). Dots are `aria-hidden`; the row reads "Sour: medium".
7. **Diet tags** (wrap, gap 6) and **safety notes**: footnote, warning icon `--color-warn-text`, text label
   ("Check with the cook: fish sauce.", "Ask for it without the pork.", "Skip the Sichuan pepper."; AC-07-04, AC-07-11, AC-07-12, AC-07-14).
8. **Actions**: row, gap 8: Eat this (Prominent, flexible width), Recipe (Bordered, book icon + "Recipe"; a button that flips the card to its recipe back, 5.7a, AC-02-29, AC-08-25),
   ⋯ (Circle icon, name "More for {dish}"; opens the card menu 5.10). **Stamped line** (AC-02-35, owner 2026-12-21):
   once Eat this is saved, a footnote line 8 below the row reads "{stamp mark} Stamped · {place mark} {place}" for the
   rest of the local day (also after a reload), in `--color-label-secondary`. The stamp mark is a 16 px circle with a
   2 px `--color-accent` ring; place mark and name come from the places table (AC-06-12), or the region name for a dish
   without a place (AC-06-11). It appears with the card cross-fade (motion 5); on the first stamp from a new place or a
   level-up the mark plays `stamp-press` once (AC-06-18). Undo of the meal removes the line. Screen readers (coordinator
   default 2026-12-26): the line is plain text read in order as "Stamped · {place}"; the stamp mark and the place mark
   (flag or pin) are hidden; the line is not a live region, because the "Stamped!" toast (AC-06-04) already announces
   the stamp, so the stamp is announced once.
9. **Swaps** (C19–C21, AC-02-20–22): footnote secondary "Swap for something" (swap icon), then a horizontally scrolling
   row of up to 4 action chips (gap 8, bleeds to the screen edge, no scrollbar). Swapped state: the line becomes
   "Swapped: spicier" plus a plain button "Back to {original}" (chevron.left). The card content cross-fades (`--duration-base`).
10. **Change captions** (AC-02-36, owner 2026-12-21; UX review R5): the same pattern as the Swapped line says on the card
   what changed, so the user does not depend on the 5 s toast. After Not for me, the replacement card shows
   "Replaced {old dish} · Undo" (Undo restores the old dish and undoes the signal, AC-04-11; when the old dish now
   breaks a rule, or no replacement was left, AC-02-36 and AC-02-43 apply). After a reason chip, what
   the card does is set in AC-02-36 only (rewritten 2026-12-25, owner decision): Too spicy and Too sweet keep the card
   and show "Noted: {chip} · Undo" (e.g. "Noted: too spicy · Undo"). "Has something I don't eat" and "Not the version
   I know" first open their pickers (AC-12-05); after a confirmed ingredient the card is replaced like after Not for
   me when the ingredient makes it ineligible (toast only, no Replaced caption, since Undo keeps the skip term,
   AC-12-08), else it stays with "Noted: has something I don't eat · Undo"; after a confirmed version the card
   cross-fades to that version and shows "Noted: not the version I know · Undo". Cancelling a picker records nothing
   and shows nothing (no caption, no toast). Footnote secondary with a plain
   Undo button (subheadline 600 tint, 44 target), in the swap line's place; it stays until picks refresh or the screen is
   left. The toasts stay as specified (AC-02-26). Text, so a screen reader reads it in order; it appears with motion 5.

**Dish detail sheet** (S8, M9, AC-03-15, AC-05-19): sheet (5.9) with the same anatomy at full length (no line clamp,
all flavour rows, textures, "What goes in" grouped as base / main / finish in a grouped list), the allergen reminder
(AC-07-15), and context-specific actions: Swipe → the four answer buttons + plain "I'm eating this now" (layout as
built in #248, implementer choice pending the owner's UI review, decisions 2026-12-26: Wouldn't order, No impression
and Would order in one row, then the Crave capsule and "I'm eating this now" on one line under it); Want to eat /
Passport → Eat this; Liked → Cook. No swaps in the sheet.

### 5.7a Dish card recipe back (proposed 2026-12-27; owner sign-off 2026-12-27 with changes; #254)

Resolves 02 open question 7 (owner sign-off 2026-12-27: minimum height, aligned Back to card, no Eat this in the
not-shown state). Behaviour: AC-02-29, AC-08-25, AC-08-26;
recipe content and states: AC-08-15 to AC-08-20 and 6.4. This section is the one place for the back's layout and flip.

**Turning the card.** The front's Recipe button (5.7 item 8) is a button, not a link: it turns the card in place
(motion 14 `card-flip`, section 7); nothing is pushed. "Back to card" on the back, or Escape while focus is inside the
back, turns it to the front. Only one card shows its back at a time: turning another card, switching Cook at home /
Eat out, Refresh picks or leaving Today turns it to its front first. The face that is not showing is `inert` and
`aria-hidden` (or unmounted), so a screen reader and the keyboard reach at most one Eat this (AC-02-29; none in the
not-shown state, below).

**Frame and size** (owner sign-off 2026-12-27). Same container as the front: `--color-surface`, `--radius-card`,
padding 16, no border or shadow, full width. Height: the larger of the front's measured height and 70% of the viewport
height (`70dvh`), capped so the whole back fits in the visible area between the navigation bar and the tab bar. The
back may be taller than the front: the cards below move down once, when the faces swap at the middle of the turn
(at once under Reduce Motion), and move back when the card turns to its front; when the cap makes the back shorter
than the front, they move up the same way. On turning, if the back's top is above the visible area or its bottom below
it, the page scrolls the card's top to the top of the content area. Readability check: at a 375 × 667 viewport with
Tweak it open, the body (below) is at least as tall as the "Quick changes" group, so scrolling the body brings every
quick chip fully into view (no chip clipped at the body's top or bottom edge). The back has three parts:

1. **Header** (fixed at the top of the back): an eyebrow, footnote `--color-label-secondary`, "Recipe", or "My version"
   when the shown recipe is the user's saved My version (AC-08-26; see below); 2 below it the dish name in title-3,
   wrapping, never truncated. Eyebrow and name form one heading (`tabindex="-1"`), read as "Recipe, {dish}" or
   "My version, {dish}".
2. **Body** (scrolls inside the back: `overflow-y: auto`, `overscroll-behavior: contain`), gap 12, in this order: the
   facts line (6.4 item 1, without the name), Servings (6.4 item 2), "Fitted to your rules" (6.4 item 3), the "Tweak it"
   control and its panel (below), Ingredients, Steps, Tip and Serve with (6.4 items 5 to 7), and the allergen reminder
   (6.4 item 8). Groups inside the back sit on `--color-surface-inset` with `--radius-control` and no side margin
   (the card is already the surface); rows follow 5.4.
3. **Action row** (fixed at the bottom of the back): hairline `--color-separator` above it, 12 above the row; row gap 8:
   Eat this (Prominent, flexible width; the same button and states as the front, 5.2, AC-02-23) and "Back to card"
   (Bordered). No ⋯ and no swaps on the back. Eat this done on the back draws its check (motion 9) and shows the toast
   as on the front; the Stamped line (5.7 item 8) appears on the front. Alignment (owner sign-off 2026-12-27), checked
   at the same viewport width: the back is taller than the front, so "Back to card" sits in the back's bottom action
   row at the same left offset from the card's left edge and the same distance from the card's bottom edge as the
   front's Recipe button (both within 1 px); Eat this does not overlap it (their boxes never intersect; gap 8, and
   "Back to card" never truncates). In the not-shown state (States below) the row has no Eat this: only "Back to card",
   in the same place.

**Tweak it.** A Bordered small button "Tweak it" (pencil icon) with `aria-expanded`; it opens a panel in place, right
below it, holding the 6.4 item 4 controls: the "Change anything…" field and the quick chips in a group labelled
"Quick changes" (`role="group"`; the chips are exactly the AC-08-17 list), then the applied changes as removable chips
(5.5 token field). A refused change shows the AC-07-21 footnote there. "Tweak it" is disabled while the recipe loads or
regenerates and hidden in the failed, unavailable and not-shown states.

**Save as My version.** A Bordered small button under the applied chips, shown once at least one change is applied
and the revised recipe has arrived. After a save it is replaced by footnote secondary "Saved as My version" with a
checkmark, and the eyebrow reads "My version", until the next change (focus and announcement: Focus and screen
readers below). A save the server refuses because the recipe breaks a rule shows the AC-07-21 footnote and stores
nothing; a save whose recipe could not be checked shows the "Save not checked" state below; any other failed save
shows the inline error (5.5) "Couldn't save. Try again." and keeps the button. Unsaved changes last only while the back is open: turning the card
to its front or leaving Today drops them, since each turn loads the recipe again (AC-08-26); a saved My version
stays (coordinator default 2026-12-28, follows the AC-08-26 safety fix; confirmed by the owner 2026-12-27).

**My version shown.** When the back opens on the user's saved My version: the eyebrow reads "My version", the Tweak it
panel starts open with the saved changes as applied chips (removing one regenerates, AC-08-17), and Save stays hidden
until a change is made. The text "My version" is always visible, not colour or icon alone.

**States** (inside the body; header and action row stay, without Eat this in the not-shown state):

| State | What shows | AC |
|---|---|---|
| Loading (the My version lookup, then the recipe) | 6.4 loading placeholders + "Writing your recipe…" (5.12; `aria-busy`) | AC-08-15 |
| Recipe | the body above | AC-08-15 to AC-08-19 |
| Regenerating after a change | placeholders over ingredients and steps only | AC-08-17 |
| Failed | compact content unavailable (5.12, no icon): "Couldn't write this recipe" + Bordered "Try again" | AC-08-20 |
| Unavailable | compact content unavailable: "Recipes aren't available right now" + Bordered "Search the web" | AC-08-20 |
| Save not checked **[safety]** (the server refused the save without naming a rule: the recipe could not be checked against one of the user's rules) | under the applied chips, in Save's place: inline error (5.5) "We couldn't check this recipe against your rules, so it wasn't saved." + Bordered small "Try again", which writes the recipe again with the same changes (a new revise request, AC-08-17), not a re-send of the same save; nothing is stored, the recipe stays shown (coordinator default 2026-12-28, PR #359 design review) | AC-08-26, AC-08-17 |
| Not shown **[safety]** (the dish no longer passes the user's rules, or its composition is unknown for one) | compact content unavailable: "Nothing fits all your rules right now" + Bordered "Review my rules" (pushes My rules); no recipe, no My version, no Tweak it, and no Eat this in the action row: only "Review my rules" and "Back to card" remain (owner sign-off 2026-12-27) | AC-08-26, AC-08-16, AC-07-16, AC-02-29 |

A saved My version that breaks a current rule is never drawn: the back shows the re-toned recipe or, when there is
none, the Failed or Unavailable state (AC-08-26).

**Focus and screen readers.** On turning to the back, focus moves to the back's heading; on turning to the front, to
the front's Recipe button. After a successful save, focus moves to the back's heading, and "Saved as My version" is
announced in a status line (`role="status"`) that is present the whole time Tweak it is open, so the announcement is
not lost (coordinator default 2026-12-28, PR #359 design review). Other state changes inside the back (recipe arrived,
regenerated) are announced through the `aria-busy` container and the visible text, not by moving focus.

### 5.8 Swipe card and actions

Labels only (AC-03-08, AC-03-12, AC-03-35): every control on the card screen carries its answer label and nothing
else. No caption, tip, counter sentence or tooltip (no `title` attribute either). Colour follows principle 3: Chili,
Matcha and Butterfly pea belong to Wouldn't order, Would order and Crave; **No impression is neutral** and uses only
grey system colours (`--color-fill`, `--color-label`, `--color-label-secondary`), never a brand colour.

- **Card** (S3–S6, AC-03-06): `--color-surface`, `--radius-card`, `--shadow-float`, padding 16; fills the width inside the
  margin and the height between the progress bar and the action row (gap 16 each). Same order and wording as the
  Today card, without Why this, actions or swaps: tile `tile-lg` centred, origin line, name title-1, native name,
  version line (5.7 item 2), description 3 lines, ingredients line (footnote secondary), up to 3 flavour word tags led on the same line by the
  heat mark (4.6, AC-02-37: 0–3 chili icons from `chili_heat`, the value the heat filter of AC-07-10 reads; gap 8; nothing
  at level 0; owner decision 2026-12-24), diet tags. Below 700 px viewport
  height: tile 80, description 2 lines. The whole card is a button ("Details for {dish}") that opens the detail sheet.
- **Crave star** (AC-03-08): a capsule on the card's top-right corner, 8 from the top and trailing edges, height
  `--spacing-control`, padding 0 12, `--color-pea-soft` fill, star icon (outline, 1em) + "Crave" in subheadline 600
  `--color-pea-text`, gap 4. Hit area 44 × 44 (`--spacing-touch`) around it. Accessible name "Crave". It is a sibling of
  the card button in the DOM (placed after it and positioned over the corner), never nested inside it, so the card
  keeps one button and the star is its own tab stop. A tap does exactly what an upward swipe does: for the pressed
  state the outline star switches to the filled star and the colours stay the same (white text on `--color-pea` is
  4.45:1 in light, below the 4.5:1 text minimum, so the capsule never turns solid; owner decision 2026-12-24: fill the
  star only, no new token), then the card flies up.
  A pointer down on the star never starts a drag or opens the detail sheet. The tile stays centred, so the corner is free
  at every card height; the star moves and rotates with the card.
- **Next card peek** (S3, A11): the next card sits behind, `scale(0.95)` and 12 px lower, no shadow, no rotation. When the
  top card leaves, it moves to scale 1 / offset 0 in `--duration-swipe`. Its star is drawn but not focusable until it is on top.
- **Drag** (S5, AC-03-07): the card follows the pointer; rotation = 12° × (dx / card width), clamped to ±12° (vertical
  drags do not rotate). Commit past 35 % of viewport width horizontally, 25 % of viewport height up or down, or a flick
  faster than 800 px/s; then fly off in that direction (`--duration-swipe`, `--ease-standard`). Below threshold: spring
  back (`--duration-spring`, `--ease-sheet`). The direction is the axis with the larger distance.
- **Drag labels** (S6, AC-03-07): title-1 bold text on a `--color-surface` pill (padding 4 12, capsule), no border or tilt,
  fading in with distance (opacity = distance / threshold, max 1):
  right "Would order" (`--color-matcha-text`, top-leading), left "Wouldn't order" (`--color-chili-text`, top-trailing),
  up "Crave" (`--color-pea-text`, bottom-centre), down "No impression" (`--color-label-secondary`, top-centre).
  All four sit 16 inside the card edge. While a drag label shows, the Crave star and any edge label take
  opacity 1 − (drag label opacity), so only one word is ever strong on the card; on an up-drag the star is exempt and
  shows the commit cue instead (below; owner decision 2026-12-24).
- **Edge labels, first batch only** (AC-03-35): during the user's first batch ever (the onboarding stack, 01), the four
  answer labels sit faintly on the card's four edges, in the card's 16 px padding band (outside the content), centred
  on each edge: top "Crave"
  (`--color-pea-text`), right "Would order" (`--color-matcha-text`), bottom "No impression" (`--color-label-secondary`),
  left "Wouldn't order" (`--color-chili-text`). Caption-2, weight 400, no fill, no icon; left and right run vertically
  (`writing-mode: vertical-rl`, and both the left and the right label turned 180°, so both read from bottom to top; accepted by the owner 2026-12-24, to be checked in the first usability test,
  `docs/known-issues.md`). "Faint" comes from the
  small size and regular weight, not from lowered opacity, so every label keeps its 4.5:1 pair on `--color-surface`.
  The top label sits between the card's leading edge and the star, centred in the free width. They are `aria-hidden`
  (the buttons carry the same names) and move with the card. They are not drawn in any later batch; there is no tip
  sentence or tutorial screen.
- **Action buttons** (S7, AC-03-08): row centred, gap 24, below the card, buttons centred on one line:
  × Wouldn't order (`--spacing-action` circle, `--color-chili` fill, xmark icon 28 `--color-on-tint`) bottom left,
  No impression (`--spacing-action-sm` circle, `--color-fill` fill, minus icon 24 `--color-label`) bottom centre,
  ♥ Would order (`--spacing-action` circle, `--color-matcha` fill, heart icon 28 `--color-on-matcha`) bottom right.
  Label below each (caption-1 600 `--color-label`, gap 4): "Wouldn't order", "No impression", "Would order"; the label
  is part of the button (one target, accessible name = the label). The smaller, grey centre button reads as the neutral
  answer. No border, no shadow. Each does exactly what the matching swipe does.
- **Progress** (S2, AC-03-12): one segment per card (10 in onboarding, 5 after), in a row under the navigation bar, each
  flexible width, height 4, gap 4, capsule; done `--color-label`, to-do `--color-fill` (no Ube here, 4.2.1; #231). Fill transition `--duration-fast`.
  No caption, no counter text. `role="progressbar"` with `aria-valuenow`, `aria-valuemax` = N and "{n} of {N}" as
  `aria-valuetext`. In the onboarding stack this bar is also the onboarding progress bar, labelled "Step 5 of 5" (6.2;
  owner decision 2026-12-24).
- **Commit cue** (motion 2; owner decision 2026-12-24): like the three bottom buttons, the Crave star capsule grows to
  1.1 once an up-drag (Crave) passes the commit threshold and goes back to 1 below it (`--duration-fast`,
  `--ease-standard`). During an up-drag the star is the matching control, so it keeps full opacity instead of fading
  with the drag label (the fade rule above applies to it on the other three drag directions); the "Crave" drag label
  and the star say the same word in the same colour.
- ~~**Tip**~~ (S13, AC-03-21): retired 2026-12-23, replaced by the edge labels above (AC-03-35).
- **Keyboard** (S9, AC-03-09): ← Wouldn't order, → Would order, ↑ Crave, ↓ No impression, Enter opens details, Backspace or Cmd/Ctrl+Z undoes.

### 5.8a Batch recap

Custom list screen at the end of every batch (AC-03-33, AC-03-34), before anything is applied. It is part of the Swipe
tab (no URL of its own; it resumes like the batch, AC-03-05).

- **Bars.** Inline navigation title "Swipe", no bar buttons (Undo is hidden: moving a dish between piles is the correction).
  Tab bar hidden: the recap is a focused step that ends with Done; a bottom action bar (5.1) holds the only button,
  Prominent "Done" (AC-03-17). Both approved by the owner 2026-12-24.
- **Piles.** Four inset grouped sections in a fixed order, 32 apart: ★ Crave, ♥ Would order, × Wouldn't order, No impression.
  Each section header is the pile's label only: icon (1em) + label in headline `--color-label`, padding 0 4 8. Icon
  colours: star `--color-pea-text`, heart `--color-matcha-text`, xmark `--color-chili-text`, minus `--color-label-secondary`.
  No count, no helper sentence, no section footer. Headers are `h2` elements and each group is a `list`.
- **Dish row.** Grouped list row (5.4) with `tile-sm`, name (body), subtitle "{flag} {place}" (footnote secondary).
  Trailing, in the ♥ Would order pile: an outline star button (44 target, icon 20 `--color-pea-text`, name
  "Move {dish} to Crave"); in the ★ Crave pile: the filled star (same size, name "Move {dish} to Would order",
  `aria-pressed="true"`). A tap on the star moves the dish between those two piles, the same toggle as the star on the
  card (AC-03-33; owner decision 2026-12-24). No other trailing control.
- **Empty pile.** The header stays; the group is a drop zone 44 high with a 1 px dashed `--color-separator` border and
  `--radius-card`, no text, `aria-hidden`. Piles are never hidden, so every pile is always a drop target.
- **Reason chips** (AC-03-34): inside each row of the × Wouldn't order pile, under the subtitle (gap 8), aligned with the
  text (not under the tile): chips (5.6) "Too spicy", "Too sweet", "Has something I don't eat", "Not the version
  I know", "Don't show again", wrapping, gap 8. No heading. "Too spicy", "Too sweet" and "Don't show again" are toggle
  chips; "Has something I don't eat" and "Not the version I know" open their pickers (AC-12-05). Off: `--color-fill`,
  `--color-label`; on: `--color-tint` fill, `--color-on-tint` text + leading checkmark; `aria-pressed`. Several may be
  on, except that "Not the version I know" and "Don't show again" turn each other off (AC-03-37); all are optional.
- **Want to eat chip** (AC-03-34): inside each row of the No impression pile, under the subtitle (gap 8): one toggle chip
  "+ Want to eat" (off: plus icon) that turns into checkmark + "Want to eat" when on; `aria-pressed`.
- **Moving by drag** (AC-03-33): press and hold a row for 300 ms with touch (or press and move 8 px with a mouse) to
  lift it: the row gets `--shadow-float` on `--color-surface` and follows the pointer vertically; the pile under the
  pointer shows a 2 px `--color-tint` outline around its group. Dropping puts the dish at the top of that pile and
  replaces its answer; chips that do not apply to the new pile are cleared and chips that still apply are kept
  (AC-03-33; owner decision 2026-12-24). Dropping outside any pile, or Escape, returns it. The page scrolls when the lifted row nears the top or bottom edge.
- **Moving without drag** (keyboard, screen readers and anyone who prefers taps): a tap, Enter or Space on the row
  (outside its star and chips) opens a menu (5.10) anchored to the row with the three other piles as items, each with
  its icon and label ("★ Crave", "♥ Would order", "× Wouldn't order", "No impression"). Choosing one moves the dish as a
  drop would. The row is a button named "{dish}, {pile}" with `aria-haspopup="menu"`. After a move, focus stays on the
  moved row in its new pile, and a visually hidden polite live region says "{dish} moved to {pile}".
- **Done.** Applies the final answers in one update (AC-03-17); while saving, the button is disabled with its label
  kept; on failure the recap stays as it was, with the toast of AC-03-17 and no sheet. After the onboarding
  batch, Done opens the reveal (6.2, AC-01-25); after every later batch the recap is dismissed and Picks Refreshed (6.6)
  opens over the next Swipe state, never over the recap (AC-03-17).
- **Accessibility.** On entry, focus moves to the first pile header. Tab order: piles top to bottom, in each row the row
  button, then its star or chips, then Done.

### 5.9 Sheets and dialogs

**Sheet** (UISheetPresentationController; K5, K6, A17). Slides up from the bottom over `--color-scrim`
(`--duration-sheet`, `--ease-sheet`); background `--color-surface`, top corners `--radius-card`. Grabber: 36 × 5 capsule
`--color-separator`, 5 from the top. Detents: medium = 50 % of the viewport height, large = viewport minus top safe area
minus 10. Drag on the grabber or content top moves between detents; drag down from medium, scrim tap or Escape dismisses.
Header: title-2 left-aligned at padding 16, optional trailing "Done" plain button (headline). Content padding 16, bottom
safe area respected. Focus moves into the sheet on open and back to the trigger on close; `role="dialog"`, `aria-modal`.

**Confirmation dialog** (UIAlertController `.alert`; K12, AC-09-11, AC-09-13): centred, width `--spacing-alert`,
`--color-surface`, `--radius-card`, over the scrim. Title headline centred, message footnote centred, padding 20 16 16.
Buttons below a hairline, side by side (two) or stacked (three), height `--spacing-touch`, body: Cancel (headline weight,
tint), destructive in `--color-destructive`. `role="alertdialog"`, focus starts on Cancel.

### 5.9a Picker sheet (draft, pending owner UI sign-off; added 2026-12-26, coordinator default, #282)

One shared component for the two picker chips, "Has something I don't eat" (ingredient mode) and "Not the version I
know" (version mode), on every surface that shows them (Today card menu 5.10, Swipe recap 5.8a, feedback sheet 6.7).
What each mode lists and stores is set in the PRD; this section only sets the look.
- Container: a medium-detent sheet (5.9), stacked over whatever opened it (the feedback sheet stays underneath).
  Header: title-2 left-aligned, a leading "Cancel" plain button (body, tint, 44 × 44 target). No Done button.
  Background `--color-surface-inset`, not the sheet default `--color-surface` (coordinator default 2026-12-26, pending
  owner UI sign-off). When the list fails to load, the footnote line "Couldn't load this list. Try again." takes the
  list's place (draft copy, pending owner UI sign-off, #282).
- Ingredient mode: title "What don't you eat?"; one inset grouped list (5.4), one row per option of AC-12-32, row
  title the ingredient as the catalog writes it (body, `--color-label`); no subtitle, icon or checkmark.
- Version mode: title "Which version do you know?"; one inset grouped list, one row per version of AC-12-30, row title
  the dish name with its `variant_label` (as on a card, AC-02-14) in the form "Dish (Variant)" (coordinator default
  2026-12-26), subtitle its `version_note` when it has one (footnote, `--color-label-secondary`; no subtitle element
  when the note is null; the row's options carry the note from the catalog snapshot, AC-11-59; built with #300 in the
  Today batch #251, until then rows show no subtitle). Empty state, when no version fits: the footnote line "No other version fits your rules."
  (`--color-label-secondary`, padding 16) and no list; closing it records nothing (AC-12-30).
- Tapping a row confirms it: the row is the button. When the pick is recorded is set by the opener's PRD (at once on
  Today and in the feedback sheet, AC-02-36, AC-04-07, AC-04-17; at the recap's Done in Swipe, AC-03-17). While a
  write runs, rows ignore further taps; on success the sheet closes and the opener goes on; on failure the sheet stays
  open, nothing is recorded, and an inline error (5.5) under the list says "Couldn't save. Try again."
- Cancel, a scrim tap, a drag down or Escape closes it with no pick and nothing recorded (AC-12-05).
- Sizes and tokens: every row at least `--spacing-touch` high and full-width (44 × 44 targets or larger, DESIGN 8), rows
  never overlap; only tokens from section 4, no hard-coded colour or size; light and dark.
- Motion: the system sheet present and dismiss (5.9; fade only under Reduce Motion, section 7). No other motion.
- Screen reader: `role="dialog"`, `aria-modal`, named by its title; rows are buttons named by their text (version rows:
  name, then note); the empty state is announced as the dialog's description. Focus moves to the first row (or Cancel
  when the list is empty) on open and back to the chip that opened it on close.
- Nothing on the sheet shows a number, score or percentage (AC-04-14).

### 5.10 Card menu

UIMenu from the ⋯ button (C18, AC-02-26). Floating panel width `--spacing-menu`, `--color-surface`, `--radius-card`,
`--shadow-float`, anchored below (or above when near the bottom) the button, over no scrim. Rows 44 high, body text,
trailing icon 17; hairline separators; groups separated by an 8 px `--color-fill` gap. Groups: [Not for me
(destructive, hand.thumbsdown)] · [Too spicy, Too sweet, Has something I don't eat, Not the version I know] · [Save to
Want to eat, Share] · [Report this reason] (AC-02-26 revised 2026-12-23; what Save writes and its toasts: AC-02-42). Not for me records Wouldn't order with Don't
show again and replaces the card (AC-02-27); what each reason chip records and whether the card stays, is replaced or
switches version is set in AC-02-36 (the two picker chips open their pickers first, AC-12-05).
Opens with a `--duration-base` scale-from-0.9 + fade (fade only under Reduce Motion). Arrow keys move, Escape closes;
`role="menu"`. Share hands off to `navigator.share`, or copies text and shows a "Copied" toast where it is missing (AC-02-28).

### 5.11 Toast

Custom (iOS has none; K4, C22, A18). Fixed above the tab bar: bottom = `--spacing-tabbar` + bottom safe area + 8; width
= screen minus 2 × 16 (max `--spacing-readable`); `--color-toast-bg`, `--radius-card`, `--shadow-float`, padding 12 8 12 16,
min height 44. Text subheadline `--color-toast-label`, max 2 lines; optional trailing Undo plain button (subheadline 600
`--color-toast-action`, 44 target). Shows for `--duration-toast`; the timer pauses while the toast has focus or hover.
One at a time; the next waits (AC-06-15). Enter: 8 px slide up + fade, `--duration-base` (fade only under Reduce Motion).
`role="status"`, `aria-live="polite"`. On screens without a tab bar, bottom = bottom action bar height + 8, or safe area + 16.
Level-up toast (AC-06-15, rewritten 2026-12-21): "You're now a {level name}." with a trailing "Share" button in the Undo
slot (same style). Share opens the system share sheet with the identity-card text of AC-05-04, or copies it and shows
"Copied" where `navigator.share` is missing (as AC-02-28).

### 5.12 Placeholders, progress and empty/error views

- **Placeholder (redacted) rows/cards** (T5, R9, A4): shapes of the real content in `--color-fill`, `--radius-control`,
  text lines 12 high. Gentle opacity pulse 1 → 0.5 → 1 over 1.2 s; static under Reduce Motion. `aria-busy="true"` on the container
  and one visually hidden "Loading" label.
- **Inline spinner** (UIActivityIndicatorView): 16 or 20 px, `--color-label-secondary`; never in a centred overlay.
- **Progress bar** (onboarding steps 1–4, study flows): height `--spacing-track`, capsule, track `--color-fill`, fill `--color-label`, the same colour as the Swipe progress (5.8), so onboarding shows one bar colour throughout (coordinator default 2026-12-26). The identity level bar is the exception: it sits on the Ube card and uses `--color-on-tint` (6.8).
- **Content unavailable** (ContentUnavailableView; T9, T10, S12, R10): centred in the free area, max width `--spacing-readable`
  minus margins: icon 48 secondary, title title-3 (gap 12), message subheadline secondary centred (gap 4), action (gap 16) as
  a Bordered button or Prominent when it is the only way forward. Later the icon slot may hold an approved illustration
  from the 4.6 step 2 pipeline (default; after dish images); the words never change.
- **First-use tip**: retired 2026-12-24 (owner; AC-02-39 and AC-05-27 retired): no first-use tips on Today or My Taste;
  the first-batch edge labels (AC-03-35) are the only first-run cue.

### 5.13 Tolerance band row (retired 2026-12-23)

Retired with AC-05-05 to AC-05-12: My Taste shows no layer-1 dimension, band or sweet spot. Kept below for history only.

Custom, read-only (M4, AC-05-05–AC-05-09). Row inside a grouped list, padding 12 16:
- Line 1: dimension name (subheadline 600) and, trailing, caption-1: "Changed" (`--color-tint`) or "Still learning" (secondary).
- Line 2 (gap 8): track, full width, height `--spacing-track`, `--color-fill`, capsule. Comfort band on it: height
  `--spacing-band`, `--color-accent`, capsule, vertically centred on the track. Uncertain band: 1 px dashed
  `--color-label-secondary` edge at both ends, band at 60 % opacity. Sweet-spot marker: `--spacing-marker` circle,
  `--color-tint` (to become `--color-label`, 4.2.1 rules 3 and 4), 2 px `--color-surface` ring.
- Line 3 (gap 4): end labels, caption-1 secondary, left and right ("mild" … "hot").
- No numbers, no handles, no hover or pressed state, not focusable; the row is one `role="img"` with the spoken label of
  AC-05-08 ("Heat: you enjoy mild to medium, sweet spot is medium. Still learning.").
- **Change animation** (A15): on the first visit after a change, band edges and marker slide from old to new positions
  (`--duration-band`, `--ease-standard`, once). The old extent stays visible as a 1 px dashed `--color-label-secondary`
  outline until the visit ends, so the change is readable without motion. Reduce Motion: no slide, the outline still shows.

### 5.14 Passport stamp

Custom (K13, K14, AC-06-07–AC-06-10). Grid of 4 columns, gap 12 horizontal / 16 vertical, cells centred.
- Stamp: `--spacing-stamp` circle, `--color-surface`, 3 px `--color-accent` border; flag emoji centred at title-1 size; no tilt, no shadow.
- Name under the stamp (gap 4): caption-2 600 `--color-label`, max 2 lines, centred, full name in the accessible label.
- Count badge "×3": top-trailing on the circle, min width 20, height 20, capsule, `--color-label` fill, caption-2 700 `--color-surface`, shown when n ≥ 2 (4.2.1 C3).
- Outline stamp (Want to eat): same circle with a 2 px dashed `--color-accent` border, transparent fill, flag at 50 % opacity.
- Empty slot: circle with a 1 px dashed `--color-separator` border, nothing inside, `aria-hidden`. At most one row.
- New stamp (AC-06-05, rewritten 2026-12-21): on the first My Taste or Passport visit after it, motion `stamp-in` plays
  once: the flag fades in while the accent ring draws around it (section 7). The fade (issue 219) and the ring (issue 226)
  are built; when a new stamp counts as seen, and Reduce Motion, follow AC-06-05. A light haptic where supported.
- Milestone press (AC-06-18): only for the first stamp from a new place and for a level-up, the small stamp mark on the
  Today card's Stamped line plays `stamp-press` once (section 7). No other stamp moment moves.

### 5.15 Icons

Line icons drawn in the SF Symbols style (an open-source icon set with matching names is chosen in the first UI sprint
and recorded in decisions.md; SF Symbols themselves are licensed for Apple platforms only). Stroke icons in outline
form; filled variant for selected tabs and toggled states. Inline icons are `1em` of the adjacent text. Emoji only for
food (image tile) and flags (always followed by the place name in text; G12–G14).

**Place marks.** Every place shows its mark followed by its display name, both from `dim_place`: the flag emoji when
the place has one, otherwise the neutral location icon (`mappin` style, same size as a flag emoji). The place mark is
one shared component that only reads the data; no component decides a mark for a particular place. A dish whose
place is known is always
shown and counted under that place name; a cuisine region name (e.g. "West Africa") appears only for dishes whose
country is unknown (AC-06-11).

## 6. Screens

Each screen lists elements top to bottom, the states it must show (with AC ids), the reference screenshots for content
and order, and the fit target. Viewports: 390 × 844 (reference) and 375 × 667 (smallest supported). "Above the fold"
means visible at 375 × 667 without scrolling.

### 6.1 Welcome and sign-in (feature 09)

**Welcome** (replaces the cover, O1, D10; AC-09-01). No bars. Centred column, max `--spacing-readable`:
app name (large-title), promise body secondary "Find what to eat tonight, picked for you." (gap 8); bottom-aligned
buttons (bottom safe area + 16, gap 12): "Continue with Google" (Bordered, neutral variant: `--color-surface` fill, label
text, hairline `--color-separator` border, Google "G" mark per Google's branding rules), "Continue with email" (Prominent);
then a plain footnote link "Privacy". Messages (AC-09-04, AC-09-14) show as footnote text above the buttons
(`--color-destructive` for errors, secondary for "Your account was deleted."). Fits above the fold.

**Email sign-in** (pushed, inline title "Sign in"; AC-09-02): grouped row with an email field (`type="email"`,
`autocomplete="email"`), inline error, bottom action bar "Send link". Sent state: content unavailable view (envelope icon)
"Check your inbox for a sign-in link." with plain "Use a different email".

**Privacy** (pushed, inline title "Privacy"; AC-09-16): readable column; title-3 headings, body paragraphs, footnote "Last updated".

### 6.2 Onboarding (feature 01)

Shell for steps 1–4 (O2, AC-01-01, AC-01-02): no tab bar. Navigation bar: Back (from step 2), and under it a progress bar
(width = margin to margin, value 20/40/60/80 %, `aria-label="Step {n} of 5"`; AC-01-01 revised 2026-12-23, AC-01-24; the rating study's steps: AC-11-30). Large title per step, subtitle
subheadline secondary under it. Bottom action bar with the primary button (and the step's plain button). Content scrolls;
the bar stays. Answers persist per step (AC-01-03).

**Step 5 progress** (the 10-card stack, AC-01-24; owner decision 2026-12-24): step 5 shows the onboarding progress bar
in the same place, labelled as the last onboarding step (`aria-label="Step 5 of 5"`), and it is not frozen at 100 %: it
fills with the 10 cards, from 0 of 10 at the first card to full when the last card is answered, before the recap and
the reveal (AC-01-25). It is drawn as the Swipe progress of 5.8 (one segment per counted card, `ONBOARDING_CARDS` = 10;
a No impression answer fills no segment, as it does not count toward the 10) with `aria-valuetext` "{n} of 10"
(AC-03-12), so the screen has one progress bar.

**Step 5 shell** (AC-01-26; coordinator default 2026-12-27): the Swipe screen of 6.5 showing the onboarding stack
(AC-12-11): inline title "Swipe", trailing Undo bar button, the one progress bar described above; no Back and no tab bar.
Empty stack, load error, resume and an already applied batch: AC-01-26 (the error uses the 5.12 content unavailable view).

| Step | Elements (top to bottom) | States | Reference |
|---|---|---|---|
| 1 "Where's home?" | Group "Your name": text field "First name (optional)" (AC-01-08). Search field "Search places" (AC-01-05). Section "Selected" (removable rows, AC-01-07). Place list: rows "{flag} {name}" with trailing checkmark, display names from the places table (ISO 3166 English short names with overrides; AC-01-06, AC-06-12). Bar: Continue (disabled until a place is chosen) + plain "Skip for now". | empty, searching, selected, skipped note (AC-01-09) | [empty](design/reference/light/onboarding-1-home-empty.png), [selected](design/reference/light/onboarding-1-home-selected.png) |
| 2 "Your top 3 dishes" | Search field "Search dishes". Suggestions (≥ 2 characters): up to 5 rows (tile-sm, name, "{flag} {place}") + row "Find “{text}”" (AC-01-10). Chosen section: rows (tile-sm, name, place, up to 3 flavour word tags) with trailing remove button and swipe-to-delete (AC-01-11). Search field hides at 3 (AC-01-15). Bar: Continue (enabled at 3). | lookup pending: spinner + "Looking it up…" (AC-01-12); "Which one?" with a small bordered button per candidate (AC-01-13); "We couldn't find this dish" + plain Try again / Remove (AC-01-14) | [search](design/reference/light/onboarding-2-favs-search.png), [lookup](design/reference/light/onboarding-2-favs-lookup.png), [done](design/reference/light/onboarding-2-favs-done.png) |
| 3 "Anything you can't eat?" | Group "Allergies": 9 multi-select rows (Peanuts, Tree nuts, Shellfish, Fish, Dairy, Eggs, Gluten, Soy, Sesame). Group "Diet": Vegetarian, Vegan, Halal, No pork (AC-01-17, D5). Coverage footnote as row subtitle on Shellfish, Eggs, Soy when chosen (AC-01-19). Group "Skip ingredients": token field (AC-01-17). Footer: "Choosing none is fine." Bar: Continue. | none selected (valid), some selected | [no-gos](design/reference/light/onboarding-3-nogos.png) |
| 4 "How do you handle heat?" | Group "Heat": 5 single-select rows Not spicy, Mild, Medium (default), Hot, Extra hot, with 0–4 chili icons (`--color-chili`, `aria-hidden`) before the checkmark (D4). Group "Numbing": segmented control No numbing · A little (default) · Bring the tingle (AC-01-20). Bar: "Build my taste". | saving: button disabled with spinner + "Building your taste…" (≤ 2 s, AC-01-21, no overlay per option A); error: footnote "We couldn't save your answers. Try again." + Try again (AC-01-22) | [heat](design/reference/light/onboarding-4-heat.png) |

**Reveal** (O10 in part, AC-01-21, AC-01-23): pushed with a fade, no back. **Accent hero band** (4.2.1 rule 2, owner
2026-12-21) over the top ~35 % of the viewport holding the large title "Your starting dishes" in
`--color-on-accent`, `--font-rounded` if the owner picks it (4.2.1 rule 7). The title is the same with or without a first name and never labels the
person: no "{Name}, you're a…" or "You're a…" (AC-01-21, AC-01-08; owner decision 2026-12-24). Below the band on
`--color-bg`: the starting dishes as grouped rows (tile-sm, name, "{flag} {place}"), the three favourites first, then any
Crave answers of the onboarding batch, as in the My Taste fallback (6.8 row 2); then, only when a taste-profile tag
already meets the evidence rule (AC-12-19), a form-style header "Taste profile" and those tags in the 6.8 tag-row layout
without "Not right" (owner 2026-12-24; hiding a tag is done on My Taste). No identity tags or identity capsules. Bottom action bar
"Show my picks" → Today with Hungry selected and picks loading (AC-01-23). No pop-in animation (A14 holds); the band is
static. Focus starts on the title.
Reference for layout only: [reveal](design/reference/light/onboarding-reveal.png) (its "you're a…" title and identity
tags are retired).

### 6.3 Today (feature 02)

Large title "Today"; subtitle footnote secondary under it with greeting and day part: "Evening, {name} · Friday" or
"Friday evening" without a name (N4, AC-02-01, AC-01-08). No live clock.

| Order | Element | Notes |
|---|---|---|
| 1 | Section label "How hungry are you?" (headline) | |
| 2 | Hunger segmented control: Peckish · Hungry · Starving | Hungry default (AC-02-01); changing it does not change shown picks until Refresh (AC-02-08) |
| 3 | Helper line (footnote secondary, gap 8) | "Something small to tide you over" / "A proper meal, nothing too heavy" / "Big, filling and fast" (AC-02-02, T2) |
| 4 | "Show my picks" (Prominent, full width) → after first tap "Refresh picks" (Bordered, full width) | T3, AC-02-03 |
| 5 | First open only: hint footnote secondary "Tell us how hungry you are and we'll pick 6 dishes." | T4 |
| 6 | Section header "Your picks" (title-3), 32 below | T6 |
| 7 | Cook at home · Eat out segmented control, with the accent marker (5.3) | AC-02-09, AC-02-10; default by day/time, then remembered |
| 8 | Notes, footnote secondary, when they apply: "No dishes from home fit your rules right now." | AC-02-12; nothing Taste-of-home related when no home (AC-02-13) |
| 9 | The dish cards for the selected segment (Cook at home up to 3, Eat out the rest of the 6; AC-02-04), stacked (5.7), 16 apart | T8, AC-02-04, AC-02-14 |

States:

| State | What shows | AC / ref |
|---|---|---|
| First open | Items 1–5; fits above the fold at 375 × 667 | AC-02-01 · [first open](design/reference/light/today-first-open.png) |
| Loading | Items 1–7 plus 2 placeholder cards; ready cards replace placeholders individually (no reordering) | AC-02-03 · [loading](design/reference/light/today-loading.png) |
| Picks | Cards fade in (`--duration-base`, all together) | A2 · [cook](design/reference/light/today-cook.png), [eat out](design/reference/light/today-eat-out.png), [card](design/reference/light/today-card.png) |
| Swapped | Card content cross-fades; "Swapped: {kind}" + Back; toast when the home pick moves segment | AC-02-21, AC-02-22 · [swapped](design/reference/light/today-swapped.png) |
| Eating | Eat this done state (check draws on) + Stamped line on the card (5.7 item 8) + "Stamped!" toast with Undo; level-up toast with Share after it | AC-02-23, AC-06-04, AC-06-15 · [eating toast](design/reference/light/today-eating-toast.png) |
| Menu open | Card menu (5.10) | AC-02-26 · [menu](design/reference/light/today-card-menu.png) |
| Recipe back | One card turned to its recipe back (5.7a, motion 14; owner sign-off 2026-12-27); the back may be taller than the front, so the cards below move down (5.7a) | AC-02-29, AC-08-25, AC-08-26 |
| Not for me | The card is replaced in place by the next eligible dish (cross-fade) + "Replaced {dish} · Undo" on the card (5.7 item 10) + toast with Undo; with no eligible replacement left the card leaves (fewer picks, no caption, toast with Undo) | AC-02-27, AC-04-11, AC-02-36, AC-02-43 |
| Card signal | Too spicy, Too sweet: the card stays + "Noted: {chip} · Undo" on the card (e.g. "Noted: too spicy · Undo") + toast. Has something I don't eat (after an ingredient is confirmed in its picker): the card is replaced in place (cross-fade) when the ingredient makes it ineligible, with the toast only, else it stays with the Noted caption. Not the version I know (after a version is confirmed): the card cross-fades to that version + Noted caption. A cancelled picker records and shows nothing. Rule: AC-02-36 (rewritten 2026-12-25, owner decision) | AC-02-26, AC-02-36, AC-12-05, AC-07-18 |
| Undo failed (added 2026-12-28, #358) | The card and its change caption unchanged (the caption's Undo still works) + toast "Couldn't undo. Try again." with "Try again" in the Undo slot (5.11); focus stays where it was | AC-02-44 |
| First picks ever | Retired 2026-12-24: no first-use tip; the first-batch edge labels are the only first-run cue | AC-02-39 (retired), AC-03-35 |
| Empty | Content unavailable: "Nothing fits all your rules right now" + Bordered "Review my rules" (pushes My rules), replacing items 7–9 | AC-02-30, AC-07-16, T9 (copy fixed, B7) · [no picks](design/reference/light/today-no-picks.png) |
| Error | Content unavailable: "Couldn't load picks. Check your connection and try again." + "Try again"; hunger control stays usable | AC-02-31, T10 |
| AI reason pending | Template reasons visible; small inline spinner after "Why this" at most | AC-02-18, T11 (replaces [reasons busy](design/reference/light/today-reasons-busy.png)) |

Keyboard and gesture-free use (AC-02-32): every card control is a button in tab order; swap row scrolls with focus.

### 6.4 Recipe (pushed from a Liked row; its content is also the Today card's recipe back, 5.7a, AC-02-29; features 08, 02)

Inline title = dish name (truncates in the bar; the full name repeats as title-2 at the top of the content). Trailing
bar button Share. Tab bar hidden; bottom action bar with Eat this (same states as the card, AC-02-23). Order:

1. Dish name (title-2) and facts line, footnote secondary: "45 min total · 20 min hands-on · Easy" (R2).
2. Group: "Servings" row with a stepper (two 44 × 32 buttons − / + in a `--color-fill` capsule, value body between; default 2; AC-08-18).
3. Group "Fitted to your rules" (R3): rows with icon + text ("Toned to Medium · 1 chili instead of 3"). Hidden when empty.
4. "Change anything…" text field with a send button, then quick chips (Original way, Quicker, Vegetarian, Less oil, Air fryer, For 4 people), then applied changes as removable chips (R4, AC-08-17). Refused change: inline footnote "That would break your rules (Shellfish)." (AC-07-21).
5. Ingredients: one group per part ("The base", "The star", "To finish") with form-style headers. Row: leading check circle (20 px; done = filled tint), name body, trailing quantity footnote secondary "200 g · 7 oz". Done rows turn secondary. Flagged ingredients: warning icon + footnote "Check the label" (AC-08-16).
6. Steps: group "Steps", one row each: number in a 24 px `--color-fill` circle (caption-1 700), text callout, footnote secondary "{n} min · {sensory cue}"; tap toggles done (checkmark replaces number, text secondary; AC-08-19).
7. Group with "Tip" and "Serve with" rows (lightbulb, fork icons).
8. Allergen reminder, footnote secondary with warning icon: "Check labels and ask the cook — we can't rule out cross-contact." (AC-07-15).

States: loading (placeholders for items 1–6 + inline "Writing your recipe…", AC-08-15; [loading](design/reference/light/today-recipe-loading.png));
recipe ([recipe](design/reference/light/today-recipe.png), [full](design/reference/light/today-recipe-full.png));
regenerating after a change (placeholders over ingredients and steps only); failed: "Couldn't write this recipe" + Try again;
unavailable: "Recipes aren't available right now" + "Search the web" (AC-08-20; [unavailable](design/reference/light/today-recipe-unavailable.png)).

### 6.5 Swipe (feature 03)

Inline navigation title "Swipe" (no large title, to leave height for the deck); trailing bar button Undo
(arrow.uturn.backward + "Undo", disabled when nothing to undo; AC-03-13). Order: progress segments (5.8, no caption),
card deck with the Crave star on the top card, action row (Wouldn't order · No impression · Would order), tab bar
(none in onboarding step 5, 6.2).
Fits without scrolling at 375 × 667 (the card shrinks; 5.8). Labels only: no caption, tip or tooltip anywhere on this screen.

| State | What shows | AC / ref |
|---|---|---|
| Batch | Top card + peek, Crave star on the top card, progress n of N (10 onboarding, 5 later) | AC-03-06, AC-03-08, AC-03-12 · [start](design/reference/light/swipe-start.png), [mid](design/reference/light/swipe-mid-batch.png) |
| Dragging | Card follows, the direction's label fades in (down: "No impression", grey, top-centre); star and edge labels fade out | AC-03-07 · [dragging](design/reference/light/swipe-dragging.png) |
| First batch ever | Faint edge labels on the card's four edges, this batch only | AC-03-35 |
| Recap | After the last card: the batch recap (5.8a); Done applies the batch, dismisses the recap and opens Picks Refreshed over the next batch or out-of-cards state (the reveal after the onboarding batch) | AC-03-17, AC-03-33, AC-03-34, AC-03-37, AC-01-25 |
| Detail | Dish detail sheet, medium detent | AC-03-15, AC-03-16 · [detail](design/reference/light/swipe-detail-sheet.png) |
| Enrichment pending | Catalog text at once, updates in place (cross-fade) | AC-03-22, S11 (replaces [enriching busy](design/reference/light/swipe-enriching-busy.png)) |
| Save failed | Card returns to top (spring back) + toast "Couldn't save that swipe. Try again." | AC-03-23 |
| Undo failed | Card and progress unchanged + toast "Couldn't undo. Try again." with "Try again" in the Undo slot (5.11); on the Swipe stack every toast sits above the answer buttons | AC-03-38 |
| Out of cards | Content unavailable: "You've seen everything for now. New dishes arrive tomorrow." + Bordered "Back to Today" | AC-03-20 · [out of cards](design/reference/light/swipe-out-of-cards.png) |
| Reduce Motion | No rotation, no fly: card fades out, next fades in (`--duration-base`); recap per section 7 row 4 | AC-03-10 |

### 6.6 Picks Refreshed (option A; features 03, 05)

Trigger: "Done" on the batch recap (5.8a) is saved (AC-03-17). Sequence, no interstitial (A13 holds):
1. The recap's Done button shows its saving state. On failure the sequence stops here: the recap stays (AC-03-17).
2. After the save, the recap is dismissed and the next Swipe state (the next batch, built after the save, or out of
   cards, 6.5) is underneath; the sheet presents over it, never over the recap (AC-03-17; coordinator default 2026-12-27),
   within 1.5 s of Done (system sheet motion, `--duration-sheet`): at the **large** detent when a
   tag or anchor changed, at the **medium** (half-height) detent when the taste is steady, so a steady sheet has no large
   empty area (AC-03-18; UX review G12, R3).
3. Sheet content, top to bottom:
   - **Accent hero band** (4.2.1 rule 2): the top of the sheet, about 35 % of the viewport at the large detent; at the
     medium detent it holds only the icon and title (about a third of the sheet). Sparkles icon 28 `--color-on-accent`
     (`aria-hidden`); title "Picks refreshed" (title-1, `--font-rounded` if picked (4.2.1 rule 7), `--color-on-accent`, gap 8). Padding 16.
   - 1–2 change lines that name dishes or taste-profile tags (AC-03-18), body, or "Your taste is steady. Your picks are
     still a good fit." The "What we learned" sentences of 2026-12-21 are superseded by the batch recap (AC-03-33, #249).
   - Buttons at the bottom: "See new picks" (Prominent) and "Keep swiping" (Bordered), gap 12, on `--color-surface`
     (never on the band, 4.2.1 C4).
4. No animation beyond the sheet itself (the band slide is retired with the bands, 2026-12-23). Reduce Motion: the sheet
   appears with a fade.
5. "See new picks" opens Today and refreshes picks; "Keep swiping" (or dismissing the sheet) closes the sheet onto the
   Swipe state already behind it; nothing returns to the recap (AC-03-17, AC-03-18).
6. The My Taste tab gets the badge (AC-03-19; `badge-in` only if the owner picks it, section 7 motion 12).

Accessibility: focus moves to the title; the change lines are read in order; native names are not used in these sentences.
Content reference (not look): [sheet](design/reference/light/picks-refreshed-sheet.png); the [calculating](design/reference/light/picks-refreshed-calculating.png) overlay is not built.

### 6.7 Feedback sheet (feature 04)

Medium-detent sheet (K10, AC-04-01–AC-04-09), opened only from a Recently eaten row (never on app open). Title "How was the {dish}?" (title-2), subtitle "It helps us pick better
next time." (subheadline secondary, gap 4), then three full-width Bordered buttons, gap 12, height `--spacing-button`:
"Crave" (star), "Would order" (heart), "Wouldn't order" (hand.thumbsdown, destructive text colour). No prominent
button: the answers carry equal weight. Wouldn't order → the same sheet shows "What didn't work?" (headline), chips
Too spicy, Too sweet, Has something I don't eat, Not the version I know, Don't show again (wrap, gap 8), and "Done" (Prominent, always enabled).
Too spicy, Too sweet and Don't show again are toggle chips; "Has something I don't eat" opens the ingredient picker and
"Not the version I know" opens the version picker (picker sheet 5.9a; what is recorded: AC-04-07). Re-ask after a
confirmed version (AC-04-17; draft, pending owner UI sign-off, 2026-12-26): the same sheet cross-fades (`cross-fade`,
section 7; instant under Reduce Motion) to the title "How was the {chosen version's name}?", the three answer buttons as
a single choice (the selected one shows a leading checkmark and `aria-pressed="true"`; the others stay Bordered), the
reason chips under Wouldn't order without "Not the version I know", and a Prominent "Done" that is disabled until an
answer is selected (the disabled look of section 5: `--color-fill` and `--color-label-secondary`, `aria-disabled`). Focus moves
to the new title. Dismissing stores no answer (AC-04-03). Toasts per AC-04-16 / AC-04-08. References: [sheet](design/reference/light/feedback-sheet.png),
[reasons](design/reference/light/feedback-not-for-me-reasons.png).

### 6.8 My Taste (features 05, 06)

Large title "My Taste"; trailing bar button Settings (gear, "Settings"). Order:

| Order | Section | Spec | AC / ref |
|---|---|---|---|
| 1 | Identity card | `--color-tint-block` card (deep Ube in both themes), `--radius-card`, padding 20, text `--color-on-tint-block` (colours: 4.2.1 C3). Level capsule (height 24, `--color-on-tint-block-soft` with `--color-on-tint-block` text, caption-1 600) "Level 4 · Wanderer"; name title-1 (`--font-rounded` only if the owner picks it, 4.2.1 rule 7; gap 8; absent without a name); up to 2 taste-profile tags (AC-05-01, AC-05-28) as capsules (height 28, subheadline 600, `--color-on-tint-block` text on `--color-on-tint-block-soft`, gap 6, wrap); stats subheadline "9 dishes · 7 places"; home footnote "Home: {flag} {place}" (one entry per home, in the user's order, separated by " · "; AC-05-01); progress bar (track `--color-on-tint-block-track`, fill `--color-on-tint-block`) + caption footnote "4 more places to Navigator" (none at the top level). Whole card is a button "Share your taste" → share sheet (AC-05-04). | AC-05-01–04, AC-05-26 · [my taste](design/reference/light/mytaste.png), [new user](design/reference/light/mytaste-new-user.png) |
| 2 | Taste profile (was "Your comfort zone"; band rows retired 2026-12-23) | Prominent header "Taste profile". **Tag group**: one row per tag, at most 5 (`TAG_MAX_SHOWN`), in the order of AC-12-19. Row padding 12 16: line 1 the tag name (headline `--color-label`, named after the food, wraps, never truncated) and, trailing, a plain button "Not right" (subheadline `--color-tint`, 44 target, name "Not right: {tag}"); line 2 (gap 4) the 2–3 example dishes the user answered, Crave first, footnote `--color-label-secondary`, joined by " · ", each Crave dish led by a filled star in `--color-pea-text` (`aria-hidden`; the row reads "crave" before that dish). Rows are not tappable. "Not right" removes the row with a `--duration-base` cross-fade (motion 5) and shows the toast "Tag hidden." with Undo (5.11). **Starting-dishes fallback** (no tag qualifies): the same group lists the user's starting dishes (the onboarding favourites kept, AC-05-41, and any Crave answers, as in AC-01-21) as rows with `tile-sm`, name and "{flag} {place}", under a form-style header "Starting dishes"; no "Not right". **Food rules part**: form-style header "Food rules" (8 below the tag group), then a group with one row: title the rules in short form, safety first: diet and allergies, then ingredients the user doesn't eat, spice level in words last ("Vegetarian · No peanuts · Skip cilantro · Medium heat", or "No rules set"; AC-05-13, AC-05-29; owner decision 2026-12-24), body, wraps to 2 lines; chevron → My rules; name "Food rules: {summary}". **Home part** (proposed, needs owner sign-off; added 2026-12-26, #288): form-style header "Home" (8 below the Food rules group), then a group with one row: title the homes per AC-05-31, body, wraps to 2 lines; chevron → Home screen (6.9a); screen reader name per AC-05-31 (always starts with "Home:"). **Favourites part** (proposed, coordinator default pending; added 2026-12-28, #309): form-style header "Favourites" (8 below the Home group), then a group with one row: title the favourites' names per AC-05-41 joined by " · " (or "No favourites"), body, wraps to 2 lines; chevron → Favourites screen (6.9b); screen reader name per AC-05-41 (always starts with "Favourites:"). No dimension, score, band or sweet spot anywhere. Hidden before onboarding. | AC-05-13, AC-05-28, AC-05-29, AC-05-31, AC-05-41, AC-12-19, AC-12-20 |
| 3 | My dishes | Prominent header "My dishes". Group of 3 rows: Liked (heart, `--color-matcha-text`), Want to eat (bookmark, `--color-tint`), Not for me (xmark, `--color-chili-text`); trailing count (body secondary) + chevron → List screen. No No impression row. | AC-05-17 · [ledger](design/reference/light/mytaste-ledger-open.png) (content only) |
| 4 | Food passport | Prominent header with trailing "See all" (when > 8 stamps); stamp grid of the latest 8, then at most one row of empty slots; empty: footnote "Tap Eat this on a pick to collect your first stamp." + one empty row | AC-06-07, AC-06-08 · [passport](design/reference/light/mytaste-passport.png) |

States: loading (placeholder card + groups); error "Couldn't load your taste." + Try again; cached read-only with a
footnote "Couldn't refresh" under the title (AC-05-25). Opening the tab clears its badge (AC-05-24).
No first-use tip (AC-05-27 retired 2026-12-24). New stamps play
`stamp-in` once in the passport grid (5.14, AC-06-05).

### 6.9 Pushed screens

| Screen | Title | Content | AC / ref |
|---|---|---|---|
| My rules | Inline "My rules" | Same groups as onboarding steps 3 and 4 (13 rules, coverage footnotes, skips, heat, numbing). Each change saves at once; toast "Saved." or "Saved. Your picks update on the next refresh." | AC-05-14–16 |
| All flavors (retired 2026-12-23, AC-05-11) | Inline "All flavors" | Group of band rows for every dimension with ranking weight; failed dimensions absent | AC-05-11 |
| List | Inline "Liked" / "Want to eat" / "Not for me" | Rows newest first: tile-sm, name, subtitle "{flag} {place} · {source or date}". Liked: Crave dishes first, then the rest, each part newest first; tap → detail sheet; trailing a star toggle (44 target, icon 20: filled `--color-pea-text` for Crave, outline `--color-label-secondary` for Would order; name "Crave", `aria-pressed`) then small bordered "Cook" → Recipe; tapping the star toggles Crave and Would order and the row moves to its part; Edit bar button + swipe to Remove. Want to eat: optional toggle chips "Cook" · "Eat out" above the group (5.6, gap 8, both off = all); trailing small bordered "Eat this"; Remove by swipe and Edit. Not for me: trailing plain "Undo" always visible (not behind a swipe). Empty: one footnote line from AC-05-22 centred in the free area. | AC-05-18–22, AC-05-30 · [undo toast](design/reference/light/mytaste-undo-toast.png) |
| Passport | Large "Passport" | Subtitle footnote "{d} dishes from {p} places"; one section per place, header headline "{flag} {place} ({count})", stamp grid; places without a country grouped by region name; last section "Want to eat" with outline stamps (tap → detail sheet with Eat this) | AC-06-09–11 · [all](design/reference/light/mytaste-passport-all.png) |
| Settings | Inline "Settings" | Group: Name (text field row, saves on blur, toast "Saved."). Group: Account (chevron), Privacy (chevron). Group: "Start over" (destructive text row). Group: "Delete account" (destructive text row). Dialogs per 5.9 with the exact copy of AC-09-11 and AC-09-13 | AC-05-23, AC-09-11–15 · [settings](design/reference/light/mytaste-settings.png), [confirm](design/reference/light/mytaste-start-over-confirm.png) |
| Account | Inline "Account" | Rows: "Email" with the address, "Signed in with" Google / Email link; group with centred destructive "Sign out" | AC-09-06 |

Deletion in progress or failed (AC-09-15): full-screen content unavailable "We couldn't finish deleting your account. We'll keep trying." with no actions.

### 6.9a Home screen (proposed, needs owner sign-off; added 2026-12-26, #288)

A pushed screen from the Home row of My Taste (6.8 row 2, AC-05-31). Behaviour, limits and copy are set in 05
(AC-05-31–AC-05-38); this section only sets the look. It reuses existing components and adds no token.
- Navigation bar: inline title "Home", Back, trailing plain "Edit" / "Done" (shown with two or more homes; when the list drops to one home, Edit mode ends; rewritten 2026-12-27, coordinator default).
- **Your homes**: form-style header "Your homes" (5.4), then one inset grouped group, one row per home in stored
  order: the place mark and display name as on onboarding step 1 (5.15 place marks, AC-06-12), body `--color-label`.
  Remove in Edit mode by a leading remove control (`--color-destructive`, 44 target, named "Remove {place}"); the 5.4
  swipe action is a later alternative, not v1 (AC-05-33). Focus (added 2026-12-27, coordinator default): after Remove,
  focus moves to the next home's remove control, else the previous home's, else the "Search places" field; after Undo,
  focus moves to the restored row. Empty (AC-05-36): the group is replaced by the AC-01-09 note as a footnote line
  in `--color-label-secondary`, padding 16, the same look as the onboarding skipped note.
- **Reorder** (Edit mode, AC-05-34; v1 is non-drag only, rewritten 2026-12-27, coordinator default): a trailing grip
  icon (`line.3.horizontal` style, 5.15, `--color-label-secondary`, 44 target) on each row is a button named
  "Reorder {place}" that opens a menu (5.10) with "Move up" and "Move down" (the one that cannot apply is left out); the
  menu floats above the list group and is never clipped by it (AC-05-34). After a move, focus stays on the moved row;
  the move announcement is the one of AC-05-34. Drag (later, not v1): the grip lifts the row with the look and pointer
  rules of the recap's "Moving by drag" (5.8a: `--shadow-float` on `--color-surface`, follows the pointer vertically,
  Escape returns it); the drop target is the gap between rows, not a pile.
- **Add a place**: below, the onboarding step-1 picker (6.2 step 1) without the name field: search field "Search
  places" (5.5) and the place list with multi-select rows (5.4); a home's row shows the trailing checkmark
  (`--color-tint`, a selection checkmark under 4.2.1 C1); tapping toggles it (AC-05-32, AC-05-33).
- Feedback: the toasts of AC-05-33 and AC-05-35 (5.11); the save error as an inline error (5.5) under the homes group.
- Colour: no accent on this screen or on the Home row. Rule C2 (4.2.1) lists every place the accent may appear and this
  screen adds none; checkmarks and the Edit button are Ube controls (C1). The identity card's home line is unchanged
  (6.8 row 1, C3).
- Motion: rows added or removed cross-fade over `--duration-base` (fade only under Reduce Motion, section 7); no
  other motion.
- States: loading (placeholder group), load error (5.12 error view, copy and Try again per AC-05-38), empty, one home (no Edit), several
  homes, Edit mode, saving error. Visual PR gate (section 10): screenshots of each state, light and dark.

### 6.9b Favourites screen (proposed, coordinator default pending; added 2026-12-28, #309)

A pushed screen from the Favourites row of My Taste (6.8 row 2, AC-05-41). Behaviour, limits and copy are set in 05
(AC-05-41–AC-05-43); this section only sets the look. It reuses the Home screen (6.9a) and onboarding step 2 (6.2)
components and adds no token.
- Navigation bar: inline title "Favourites", Back, trailing plain "Edit" / "Done" (shown with one or more favourites;
  when the list is empty, Edit mode ends).
- **Your favourites**: form-style header "Your favourites" (5.4), then one inset grouped group, one row per favourite in
  position order with the onboarding step-2 row content (tile-sm, name, "{flag} {place}"), body `--color-label`.
  Remove in Edit mode by a leading remove control (`--color-destructive`, 44 target, named "Remove {dish}"), as 6.9a;
  no reorder (order has no effect). Focus after Remove and Undo follows 6.9a (next row's remove control, else the
  previous one's, else the search field; after Undo, the restored row). Empty: the group is replaced by one footnote
  line "No favourites" in `--color-label-secondary`, padding 16.
- **Add a dish** (shown while fewer than 3 favourites): the onboarding step-2 search field and suggestion list, the
  "Find this dish" row and the pending, "Which one?" and failure rows exactly as in 6.2 step 2; tapping a suggestion
  adds it (AC-05-42). With 3 favourites the search hides, as in onboarding (AC-01-15).
- Feedback: the toasts of AC-05-42 (5.11); the save error as an inline error (5.5) under the favourites group.
- Colour: no accent on this screen or on the Favourites row (rule C2, 4.2.1, unchanged); Edit is an Ube control (C1).
- Motion: rows added or removed cross-fade over `--duration-base` (fade only under Reduce Motion, section 7).
- States: loading (placeholder group), load error (5.12 error view, copy and Try again per AC-05-43), empty, one to
  three favourites, Edit mode, lookup pending, saving error. Visual PR gate (section 10): screenshots of each state,
  light and dark.

### 6.10 Group recommendations (placeholder; built next round, feature 10)

To be specified in full before the group sprint. Already fixed by this spec: the entry point is a Bordered "Eat with
others" button at the end of Today (hidden in v1); the lobby (invite link, 6-character code, member rows with display
names only, AC-10-01–04) is a pushed screen built from grouped lists; host controls reuse the two segmented controls;
group picks reuse the dish card (5.7) plus a Fits tag "Fits everyone's rules" and one footnote line per member
(AC-10-09); "Nothing fits everyone's rules right now." uses the content unavailable view (AC-10-10); "Did you eat {dish}?"
is a confirmation dialog (AC-10-11). No new tokens are expected.

## 7. Motion

The prototype had 23 custom motions (audit section 12); the audit kept seven. On 2026-12-21 the owner raised the set to
**12 named motions** (asked for "about 12"; a thirteenth, the Had it card turn of issue 222, is retired 2026-12-24;
a fourteenth, `card-flip` for the Today card's recipe back, is added 2026-12-27 with owner sign-off),
because the reviews showed the two payoff moments, Eat this and a new stamp, had no motion at all and that haptics do
nothing on iPhone Safari (UX review 5.4, visual review "Motion inventory"). Everything else is a system-style
transition (sheet, fade, dialog, menu). Under `prefers-reduced-motion: reduce`, `globals.css` cuts every animation and
transition to 1 ms, and each motion below states what replaces it.

**Rules** (owner 2026-12-21):
1. Every motion is named here and uses duration and easing tokens; no motion outside this table.
2. Every motion has a Reduce Motion fallback: a fade, or the end state at once. The end state carries the same
   information as the motion (WCAG 2.2 SC 2.3.3; HIG Motion "make motion optional").
3. Anything that fires on every card or every 10 cards (swipe, progress, Picks Refreshed, tab badge) takes at most
   about 400 ms.
4. No infinite decorative loops. The only loop is the placeholder pulse, and only while something loads.
5. Never: a full-screen "calculating" or "getting to know you" animation (A13, O9), floating emoji, tilts, sticker
   bounce or overshoot pop-ins on frequent screens (A2, A14, G7).
6. Celebration is reserved for two milestones (first stamp from a new place, level-up), once each (AC-06-18).

| # | Motion | Trigger | Duration / easing | Reduce Motion | Audit / AC |
|---|---|---|---|---|---|
| 1 | `swipe`: drag follow + rotation (±12°), fly-off, spring back | every Swipe card | follow live; `--duration-swipe`; `--duration-spring` `--ease-sheet` | No rotation; fade out / fade in | A9, AC-03-10 |
| 2 | `drag-cue`: drag label fade-in (the Crave star and first-batch edge labels fade out in step; on an up-drag the star does not fade), and the matching action button grows to 1.1 once the drag passes the commit threshold (back to 1 below it; default, owner 2026-12-21); for an up-drag (Crave) the matching control is the Crave star capsule, which grows to 1.1 the same way (owner decision 2026-12-24, 5.8) | during a drag | label proportional to distance; button or star `--duration-fast` `--ease-standard` | Label opacity only; button or star does not scale: a button shows its pressed state (`--color-fill` fill) at once, also when a row button or arrow key commits while the card fades; the star's outline star turns filled at once (its pressed state, 5.8) | A10, UX review R7, AC-03-07, AC-03-08, AC-03-35 |
| 3 | `next-card`: next card moves up | every Swipe card | `--duration-swipe` | Fade in | A11 |
| 4 | `recap-move`: recap row lift, follow and drop; menu or star move between piles (replaces the retired `band-move`, 2026-12-23) | batch recap (5.8a) | lift `--duration-fast`; follow live; drop and move `--duration-base`, `--ease-standard`; release outside a pile returns in `--duration-spring`, `--ease-sheet` | No transitions: the shadow appears at once, the row follows the pointer (direct manipulation), and drop, return and moves are instant | AC-03-33 |
| 5 | `cross-fade`: content swap (AI reason, swap, enrichment, Not for me replacement, picks appear, last card → recap, hidden tag row, Stamped line, change captions) | on change | `--duration-base` | Instant swap | A2, A3, A5, AC-02-35, AC-02-36 |
| 6 | `placeholder`: pulse 1 → 0.5 → 1 | only while loading | 1.2 s loop, stops when content arrives | Static | A4 |
| 7 | `toast`: in / out, 8 px rise + fade | each toast | `--duration-base` | Fade only | A18 |
| 8 | `push` / `pop`: slide 100 % / 30 % parallax, tab bar still (built, issue 220) | in-app navigation one level deeper or back | `--duration-sheet` `--ease-sheet` | No transition (instant) | §7 system-style, G18 |
| 9 | `confirm`: Eat this checkmark draws on (stroke) as the button turns Matcha | a saved Eat this | `--duration-confirm` (300 ms) `--ease-emphasized` | Matcha and check appear complete | C15, AC-02-23, AC-02-35 |
| 10 | `stamp-in`: flag fades in while the accent ring draws around it, once per stamp | first My Taste / Passport visit after a new stamp | `--duration-stamp` (450 ms) `--ease-emphasized` | Flag and ring appear complete, no animation | A16 (reversed in part), AC-06-05 |
| 11 | `stamp-press`: the small stamp mark on the card's Stamped line scales 1.15 → 1 while its ring fades in (rewritten 2026-12-27, coordinator default: matches the build), once | first stamp from a new place; level-up | `--duration-press` (400 ms) `--ease-emphasized` | Mark appears still | A16, design §11 (reversed in part), AC-06-18 |
| 12 | `badge-in`: tab dot scales 0 → 1.25 → 1 (not decided: owner UI sign-off batch with screenshots of pop and plain appear, decisions 2026-12-26, #234) | My Taste dot appears | `--duration-base` `--ease-standard` | Dot appears | N2, AC-03-19, AC-06-05 |
| 13 | ~~`card-turn`~~ retired 2026-12-24: the Had it action no longer exists (Stream 1 answer scale) | — | — | — | — |
| 14 | `card-flip` (owner sign-off 2026-12-27; 5.7a): the Today card turns about its vertical axis; the showing face scales horizontally 1 → 0, the other face then 0 → 1 (2D, no perspective); the card takes the other face's height when the faces swap, so the cards below move then (the back may be taller than the front, 5.7a); a needed page scroll to the card's top runs with it | Recipe on a Today card; "Back to card" or Escape on its back | each half `calc(var(--duration-sheet) / 2)`, `--ease-standard` | No turn and no smooth scroll: the other face shows at once; focus moves as in 5.7a | AC-02-29, AC-08-25 |

**New motion tokens** (values proposed here; each is added to `tokens.css`, `token-map.json` and the 4.5 table in the
first PR that uses it, never before, so the token check stays green):
- `--ease-emphasized`: `cubic-bezier(0.2, 0, 0, 1)` (fast start, soft landing; confirm, stamp-in, stamp-press)
- `--duration-confirm`: `300ms`
- `--duration-stamp`: `450ms`
- `--duration-press`: `400ms`

System-style transitions: sheet present, dialog fade + scale from 1.05, menu scale from 0.9, segmented selection slide,
progress fill. Push/pop is built with React's `<ViewTransition>` (issue 220): `src/ui/nav-direction.ts` holds the screen stack
(which screen is pushed from which), and only an in-app navigation one level deeper (push) or back up (pop) slides;
a tab switch, a flow step, browser Back/Forward and Reduce Motion start no transition at all (instant), and the tab
bar holds still while the screen above it slides. Haptics where supported, always through `src/lib/haptic.ts`
(`navigator.vibrate`): 10 ms on swipe commit, 30 ms on Eat this, 10 ms on a new stamp (A23). iPhone Safari has no
Vibration API, so no moment may rely on a haptic.

## 8. Accessibility

- WCAG 2.2 AA: contrast pairs are machine-checked (section 4.2); 44 × 44 targets; focus visible; no information by colour alone.
- Every gesture has a button: swipe actions, swipe-to-delete (visible remove or Edit), sheet dismiss (Done / Escape).
- Screen reader text: origin "Origin: {place}"; taste tag rows read the tag, then the example dishes ("crave" before a Crave dish); flavour dots as words; heat mark as "Mild heat" / "Medium heat" / "Hot" (4.6); Swipe progress reads "{n} of {N}" in `aria-valuetext` (5.8, AC-03-12); stamps "{dish}, {place}, eaten 3 times"; Taste of home marker per AC-02-10; badge ", new".
- Native-script names carry `lang` (BCP 47 from enrichment).
- Live regions: toasts (`polite`); loading containers `aria-busy`; Picks Refreshed moves focus to its title; a card flip moves focus as in 5.7a.
- Text scales with browser font size (rem type); at 200 % the card meta wraps, tags wrap, and the swipe tile shrinks before text does.
- Reduce Motion respected (section 7). Dark mode follows the system; there is no in-app theme switch in v1.

## 9. Words on screen

Sentence case everywhere; friendly, specific, never snobby. Internal terms never appear (PRD rule 7; AC-02-19, AC-08-12):

| Internal | On screen |
|---|---|
| Similarity score, vector match | the "Why this" sentence |
| Learned layer-1 ceiling | never shown as a number; spice level in words under Food rules |
| Just-about-right point | not modelled (no sweet spot, 12) |
| Profile update | "Picks refreshed", a new taste-profile tag |
| Diversity re-ranking | "Swap for something" |
| Negative signal | "Not for me" |
| Familiarity | "Taste of home" |
| Cold start | "We're still learning your taste" |
| Gated-dish unlock (`GATED_UNLOCK`, 12; there is no openness score) | never shown |
| Consumption event | "Eat this" → "Stamped!" |

Never on screen: scores, percentages, "algorithm", "AI", "model", "exotic", "strange", "weird", "bizarre",
"surprisingly", "acquired taste", "safe", "allergen-free", "guaranteed" (AC-07-15).

## 10. Visual PR gate (definition of done for UI)

A pull request that adds or changes UI is not done until its description has, in the "UI changes" section of the PR template:
1. **Screenshots of the app** for every screen and state it touches, at 390 × 844, light and dark, 1x, placed **next to the
   matching prototype reference** from `docs/design/reference/` (same screen and state) so the reviewer can compare content and order.
2. **Token check output**: `node docs/design/check_tokens.mjs` (also part of `npm test`), with 0 problems.
3. **Intentional differences**: a list of every visible difference from the reference, each with the audit row, AC or section here that causes it.
   Owner decisions of 2026-12-21 (hero band, wide tile, dish-form icons, heat mark) are cited by
   their `decisions.md` row. (The 2026-12-21 action-coloured progress is replaced: every progress fill is `--color-label`, 5.8.)
4. **Motion**: for a PR that adds or changes a motion of section 7, the motion's name, a frame strip or short recording,
   and the same state under Reduce Motion (Playwright `reducedMotion: "reduce"`).
5. The reviewer opens the screenshots before approving.

Approved app screenshots are committed to `docs/design/app/<screen>-<state>-<light|dark>.png` (1x) in the same PR. Once a
screen has approved app screenshots, they are the look reference for later changes to it; the prototype screenshots remain
the reference for content and order.

## 11. Do and don't

| Do | Don't |
|---|---|
| Use tokens through Tailwind utilities (`bg-surface`, `text-footnote`, `rounded-card`) | Hard-code colours, px sizes or arbitrary values (`text-[#333]`, `p-[13px]`); the check fails |
| Use grouped lists and system-style controls | Build custom pickers, accordions or popups where a list, sheet or menu does the job |
| Pair every place mark with the place name; take names and flags from the `places` table | Build a place name or flag in a component; write a place name in code |
| Keep one prominent button per view | Put two filled buttons side by side |
| Show progress inline; let content appear when ready | Cover content with a centred loader |
| Keep cards flat on the grouped background | Add borders, hard shadows, tilts or dotted backgrounds |
| Use Chili / Pea / Matcha only for Wouldn't order / Crave / Would order (buttons, drag labels) | Use action colours for decoration |
| Animate only the named motions in section 7, each with its Reduce Motion fallback | Add loops, pop-ins, bounces, wobbles, tilts, floating emoji or full-screen waits; celebrate anything beyond the two milestones (AC-06-18) |
| Use the accent as a hero band only on the reveal and Picks Refreshed; Ube only on controls and the identity card (4.2.1 C1-C4) | Fill a whole screen with the accent, put a purple cover, or put the accent on an Ube block or Ube on the accent |
| Show region colour on the dish tile, softened, and the heat as chillies with words for screen readers | Wash a whole card in a region colour, or turn the heat mark into something the user can drag or edit |
| Show only approved dish illustrations, else the `eat_format` icon | Show a draft or unreviewed generated image |
| Respect safe areas through the shell | Let content run under the home indicator or the notch |

## 12. Changes from design.md v2.1 and the prototype (summary)

| | Prototype / v2.1 | This spec |
|---|---|---|
| Fonts | 2 web fonts (Bricolage Grotesque, Instrument Sans) | System stack, 0 downloads |
| Font sizes | 20 distinct (10.5–66 px), 5 weights | 11 text styles, 4 weights |
| Corner radii | 16 distinct | 3 |
| Paddings | 18 distinct | 4 px grid (9 steps) |
| Shadows | 5 (hard offset) | 1 soft, floating elements only |
| Colour custom properties | 38 | 32 colour tokens (16 measured from the prototype, both themes), 30 contrast pairs checked |
| Custom motions | 23 | 13 named motions (7 until 2026-12-21; one retired since), each a token with a Reduce Motion fallback; a 14th, `card-flip`, added 2026-12-27 (owner sign-off) |
| Overlays before the payoff | 2 (3.4 s and 4.6 s) | 0 |
| Captured prototype states | 52 | 18 screens + 7 overlay components (every captured state maps to one of them or is removed in 2.3) |
