# Flavor Hunter: design spec (v3, iOS-native look)

| | |
|---|---|
| Status | Draft for owner approval (Step 4 of the rebuild) |
| Date | 2026-12-17 |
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
- **Brand colours are measured, not typed.** The 16 tokens the audit keeps from the prototype (Ube, Mango, Chili,
  Matcha, Butterfly pea, diet tag colours, image-tile tint) must equal the prototype's **computed** values in
  [`design/prototype-tokens.json`](design/prototype-tokens.json), for light and dark. The check script enforces it.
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
| Picks Refreshed | Sheet, option A (6.6) | 03, 05 |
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
| "Calculating" overlay after Swipe and "Building your taste" overlay after onboarding | Owner chose option A (no interstitial) | A13, O9, section 10 of the audit |
| Cover screen emoji cloud, tilted badge, giant shadowed title | Decoration; replaced by a plain Welcome (feature 09) | O1, A1 |
| Sticker look: 2 px dark borders, hard offset shadows, dotted background, tilted elements, per-dish colour wash | Decoration; the strongest non-iOS signal | G5–G7, G10 |
| Card flip for Recipe and for swaps | Replaced by a pushed screen and a cross-fade | C16, C21, R1, R11 |
| Centred busy loaders that cover content | Replaced by inline progress | T11, S11, R9, K9, A20 |
| Ledger accordions and "See all" inside them | Replaced by pushed list screens | M8, M11, A19 |
| Curious list and Curious outline stamps | Curious no longer exists (2026-12-23); lists are Liked / Want to eat / Not for me | D2, D3 |
| Web fonts (Bricolage Grotesque, Instrument Sans) | System font stack | G1 |
| Emoji used as UI icons | Line icons; emoji only for food and flags | G12, G13 |

## 3. Principles

1. **One loud thing per tab.** Today: the dish card. Swipe: the card deck. My Taste: the identity card. Everything else is a quiet system control.
2. **System first.** If iOS has a control for the job (segmented control, grouped list, sheet, menu, alert, stepper, search field), use its look and behaviour. Custom only where the product needs it: dish card, swipe deck, passport stamp, image tile.
3. **Colour has meaning.** Ube is the tint (interactive). Mango means home and stamps. Chili / Butterfly pea / Matcha mean Wouldn't order / Crave / Would order, everywhere. No other decorative colour.
4. **Never colour alone.** Every coloured meaning also has an icon and a word (diet tags, action buttons, notes).
5. **Explain like a food writer, never like a model.** No scores, percentages or model words on screen (section 9).
6. **Motion only when it informs.** Seven motions are kept (section 7); each has a Reduce Motion fallback.
7. **Every culture at full size.** Native-script names with `lang`, no truncation of dish or place names inside a card, place names from the `places` table (AC-06-12).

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

### 4.2 Colour: brand (P = measured from the prototype)

| Token | Light | Dark | Prototype | Role |
|---|---|---|---|---|
| `--color-tint` | `#5B3A8C` | `#B9A2E6` | P `--brand` | Ube. App tint: buttons, links, selected tab, checkmarks, band marker, progress fill, focus ring. |
| `--color-on-tint` | `#FFFFFF` | `#1C1714` | P `--on-brand` | Text and icons on a tint fill; also icons on Chili fills. |
| `--color-tint-soft` | `rgba(91, 58, 140, 0.12)` | `rgba(185, 162, 230, 0.16)` | P `--brand-12` | Bordered (tinted) buttons, "You loved this" tag. |
| `--color-mango` | `#FFB627` | `#FFC24F` | P `--accent` | Mango. Fills only: Taste of home tag and segment dot, stamp ring, level capsule, tab badge. |
| `--color-on-mango` | `#2A1E1A` | same | (prototype ink) | Text on Mango. |
| `--color-chili` | `#E4572E` | `#FF7A52` | P `--heat` | Chili. Wouldn't order button fill, heat glyphs. Icons and large shapes only. |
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
least 3:1. The 30 pairs are listed in `token-map.json` under `contrast`. Example results: `label-secondary` on `bg`
4.54 (light), `pea-text` on `pea-soft` 4.93, `on-mango` on `mango` 9.2, `toast-action` on `toast-bg` 5.07 (dark).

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
| `--spacing-tile-md` | `64px` | Image tile on Today card and detail sheet |
| `--spacing-tile-lg` | `120px` | Image tile on the swipe card (80 when the viewport is under 700 px high) |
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
| `--ease-standard` | `cubic-bezier(0.25, 0.1, 0.25, 1)` | Fades, cross-fades, fills, fly-off, band slide |
| `--ease-sheet` | `cubic-bezier(0.32, 0.72, 0, 1)` | Sheet present/dismiss, spring-back of a released card |
| `--duration-fast` | `150ms` | Progress segment fill, pressed states |
| `--duration-base` | `200ms` | Fades, cross-fades, toast in/out, new stamp fade |
| `--duration-swipe` | `250ms` | Card fly-off |
| `--duration-spring` | `300ms` | Card spring-back |
| `--duration-sheet` | `350ms` | Sheet present/dismiss |
| `--duration-band` | `600ms` | Unused: tolerance bands retired 2026-12-23; token kept until removed |
| `--duration-toast` | `5000ms` | Toast visible time (Undo window, AC-02-23) |

`--shadow-float` (light / dark values in the row) is the only shadow, used only by floating things: the top swipe card, the
toast, menus and a lifted recap row (5.8a). Cards, buttons and list groups have no border and no shadow. Sheets have no shadow (the scrim separates them).

### 4.6 Image tile

Until real photos exist, a dish shows its emoji (food emoji only) centred in a rounded-square tile tinted by the dish's
cuisine region. The hue comes from data (`--tile-hue`, a number 0–360 set inline per dish); saturation and lightness are tokens:
`background: hsl(var(--tile-hue) var(--tile-saturation) var(--tile-lightness))`. Emoji size = 55 % of the tile, upright, no shadow.

| Token | Light | Dark | Prototype |
|---|---|---|---|
| `--tile-saturation` | `92%` | `24%` | P `--ts` |
| `--tile-lightness` | `95%` | `17%` | P `--tl` |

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
border. `aria-current="page"` on the selected tab. **Badge** (N2, AC-03-19, AC-05-24, AC-06-05): an 8 px Mango dot at
the icon's top-trailing corner, no number; the tab's accessible name gains ", new". Hidden during onboarding and on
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
`--color-on-matcha` checkmark + "Eating this", `aria-disabled="true"`. While saving: label stays, button disabled; failure
returns it to "Eat this" (AC-02-25). One prominent button per view.

### 5.3 Segmented control

UISegmentedControl (T1, T7, O7). Height `--spacing-control`, track `--color-fill`, radius `--radius-control`, padding 2.
Selected segment: `--color-segment-selected`, radius `calc(var(--radius-control) - 2px)`, subheadline 600 `--color-label`.
Unselected: subheadline 400 `--color-label`, no background. Separators between unselected segments: hairline
`--color-separator`, 16 high. Selection moves with a `--duration-base` slide (instant under Reduce Motion). Semantics:
`role="radiogroup"` with `role="radio"` segments; arrow keys move selection.

Taste of home marker (AC-02-10): an 8 px Mango dot after the label of the segment that holds the Taste of home pick when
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
- Selection rows: multi-select (rules) and single-select (heat, home list) show a trailing checkmark when on; `role="checkbox"` / `role="radio"` with `aria-checked`; the whole row toggles.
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
| Toggle chip | same | off: `--color-fill`, label text; on: `--color-tint` fill, `--color-on-tint` text + leading checkmark | Feedback reasons (K10), skip tokens, recap reason and "+ Want to eat" chips (5.8a), Want to eat list filter (6.9) |
| Context tag | height 24, padding 0 8, capsule, caption-1 600, leading icon 12 | Taste of home: `--color-mango` / `--color-on-mango`, house icon. You loved this: `--color-tint-soft` / `--color-tint`, heart icon. New for you: `--color-pea-soft` / `--color-pea-text`, sparkle icon | Card tag (C3, AC-02-14, AC-02-17) |
| Diet tag | height 24, padding 0 8, capsule, caption-1 600, leading symbol | Fits: `--color-ok-bg` / `--color-ok-text` + checkmark ("No dairy"; never "...-free", owner 2026-12-19). Contains / ask: `--color-warn-bg` / `--color-warn-text` + warning ("Has meat", "Ask without the meat"). Unknown: `--color-fill` / label secondary + question mark | C13, AC-07-14 |
| Flavour word tag | height 24, padding 0 8, capsule, caption-1, `--color-fill` / label | Favourites rows and swipe card flavour words (AC-01-11, AC-03-06) |

Tags are never tilted, never bordered. Only one context tag per card, in the priority order of AC-02-14.

### 5.7 Dish card (Today) and dish detail

Custom view (C1–C22, AC-02-14). Container: `--color-surface`, `--radius-card`, padding 16, no border or shadow, full
width inside the screen margin; 16 between cards. Order top to bottom, gaps 12 unless noted:

1. **Header row**: image tile `tile-md` (radius control) leading; beside it (gap 12) the origin line, footnote
   secondary "{flag} {place}" (`aria-label="Origin: {place}"`), and the context tag 4 below it.
2. **Dish name**: title-2, wraps, never truncated. **Native name** (when known) 2 below: subheadline secondary with `lang`.
3. **Description**: body, max 3 lines (line clamp; full text in the detail sheet).
4. **Meta line**: footnote secondary with leading icons (clock, basket, fork): Cook "35 min · Easy" or "5 key ingredients · Easy"
   (AC-02-15); Eat out "Easy to find" / "Findable" / "Harder to find", omitted when empty (AC-02-16). No distance, price, open status.
5. **Why this**: body; "Why this" in headline weight as a run-in lead, then the reason. No box. The AI reason replaces the
   template with a `--duration-base` cross-fade inside a block whose height may only grow; buttons below never jump up (AC-02-18).
   A 16 px inline spinner may sit after the lead-in while the AI reason loads; nothing covers the card.
6. **Flavour rows** (max 3; C11): block on `--color-surface-inset`, radius control, padding 8 12. Row (height 28): name
   subheadline, five 8 px dots (gap 4; filled `--color-tint`, empty `--color-fill`), note caption-1 600 `--color-tint`
   ("just right" with checkmark icon, "bolder than usual"). Dots are `aria-hidden`; the row reads "Sour: medium, just right".
7. **Diet tags** (wrap, gap 6) and **safety notes**: footnote, warning icon `--color-warn-text`, text label
   ("Check with the cook: fish sauce.", "Ask for it without the pork.", "Skip the Sichuan pepper."; AC-07-04, AC-07-11, AC-07-12, AC-07-14).
8. **Actions**: row, gap 8: Eat this (Prominent, flexible width), Recipe (Bordered, book icon + "Recipe"; pushes 6.4),
   ⋯ (Circle icon, name "More for {dish}"; opens the card menu 5.10).
9. **Swaps** (C19–C21, AC-02-20–22): footnote secondary "Swap for something" (swap icon), then a horizontally scrolling
   row of up to 4 action chips (gap 8, bleeds to the screen edge, no scrollbar). Swapped state: the line becomes
   "Swapped: spicier" plus a plain button "Back to {original}" (chevron.left). The card content cross-fades (`--duration-base`).

**Dish detail sheet** (S8, M9, AC-03-15, AC-05-19): sheet (5.9) with the same anatomy at full length (no line clamp,
all flavour rows, textures, "What goes in" grouped as base / main / finish in a grouped list), the allergen reminder
(AC-07-15), and context-specific actions: Swipe → the four answer buttons + plain "I'm eating this now"; Want to eat /
Passport → Eat this; Liked → Cook. No swaps in the sheet.

### 5.8 Swipe card and actions

Labels only (AC-03-08, AC-03-12, AC-03-35): every control on the card screen carries its answer label and nothing
else. No caption, tip, counter sentence or tooltip (no `title` attribute either). Colour follows principle 3: Chili,
Matcha and Butterfly pea belong to Wouldn't order, Would order and Crave; **No impression is neutral** and uses only
grey system colours (`--color-fill`, `--color-label`, `--color-label-secondary`), never a brand colour.

- **Card** (S3–S6, AC-03-06): `--color-surface`, `--radius-card`, `--shadow-float`, padding 16; fills the width inside the
  margin and the height between the progress bar and the action row (gap 16 each). Same order and wording as the
  Today card, without Why this, actions or swaps: tile `tile-lg` centred, origin line, name title-1, native name,
  description 3 lines, ingredients line (footnote secondary), up to 3 flavour word tags, diet tags. Below 700 px viewport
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
  opacity 1 − (drag label opacity), so only one word is ever strong on the card.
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
  flexible width, height 4, gap 4, capsule; done `--color-tint`, to-do `--color-fill`. Fill transition `--duration-fast`.
  No caption, no counter text. `role="progressbar"` with `aria-valuenow`, `aria-valuemax` = N and "{n} of {N}" as
  `aria-valuetext`.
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
  text (not under the tile): toggle chips (5.6) "Too spicy", "Too sweet", "Has something I don't eat", "Not the version
  I know", "Don't show again", wrapping, gap 8. No heading. Off: `--color-fill`, `--color-label`; on: `--color-tint` fill,
  `--color-on-tint` text + leading checkmark; `aria-pressed`. Several may be on; all are optional.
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
  kept; on failure a toast "Couldn't save your answers. Try again." and the recap stays as it was. After the onboarding
  batch, Done opens the reveal (6.2, AC-01-25); after every later batch it opens Picks Refreshed (6.6).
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

### 5.10 Card menu

UIMenu from the ⋯ button (C18, AC-02-26). Floating panel width `--spacing-menu`, `--color-surface`, `--radius-card`,
`--shadow-float`, anchored below (or above when near the bottom) the button, over no scrim. Rows 44 high, body text,
trailing icon 17; hairline separators; groups separated by an 8 px `--color-fill` gap. Groups: [Not for me
(destructive, hand.thumbsdown)] · [Too spicy, Too mild, Too heavy] · [Save for later, Share] · [Report this reason].
Opens with a `--duration-base` scale-from-0.9 + fade (fade only under Reduce Motion). Arrow keys move, Escape closes;
`role="menu"`. Share hands off to `navigator.share`, or copies text and shows a "Copied" toast where it is missing (AC-02-28).

### 5.11 Toast

Custom (iOS has none; K4, C22, A18). Fixed above the tab bar: bottom = `--spacing-tabbar` + bottom safe area + 8; width
= screen minus 2 × 16 (max `--spacing-readable`); `--color-toast-bg`, `--radius-card`, `--shadow-float`, padding 12 8 12 16,
min height 44. Text subheadline `--color-toast-label`, max 2 lines; optional trailing Undo plain button (subheadline 600
`--color-toast-action`, 44 target). Shows for `--duration-toast`; the timer pauses while the toast has focus or hover.
One at a time; the next waits (AC-06-15). Enter: 8 px slide up + fade, `--duration-base` (fade only under Reduce Motion).
`role="status"`, `aria-live="polite"`. On screens without a tab bar, bottom = bottom action bar height + 8, or safe area + 16.

### 5.12 Placeholders, progress and empty/error views

- **Placeholder (redacted) rows/cards** (T5, R9, A4): shapes of the real content in `--color-fill`, `--radius-control`,
  text lines 12 high. Gentle opacity pulse 1 → 0.5 → 1 over 1.2 s; static under Reduce Motion. `aria-busy="true"` on the container
  and one visually hidden "Loading" label.
- **Inline spinner** (UIActivityIndicatorView): 16 or 20 px, `--color-label-secondary`; never in a centred overlay.
- **Progress bar** (onboarding, identity level): height `--spacing-track`, capsule, track `--color-fill`, fill tint.
- **Content unavailable** (ContentUnavailableView; T9, T10, S12, R10): centred in the free area, max width `--spacing-readable`
  minus margins: icon 48 secondary, title title-3 (gap 12), message subheadline secondary centred (gap 4), action (gap 16) as
  a Bordered button or Prominent when it is the only way forward.

### 5.13 Tolerance band row (retired 2026-12-23)

Retired with AC-05-05 to AC-05-12: My Taste shows no layer-1 dimension, band or sweet spot. Kept below for history only.

Custom, read-only (M4, AC-05-05–AC-05-09). Row inside a grouped list, padding 12 16:
- Line 1: dimension name (subheadline 600) and, trailing, caption-1: "Changed" (`--color-tint`) or "Still learning" (secondary).
- Line 2 (gap 8): track, full width, height `--spacing-track`, `--color-fill`, capsule. Comfort band on it: height
  `--spacing-band`, `--color-mango`, capsule, vertically centred on the track. Uncertain band: 1 px dashed
  `--color-label-secondary` edge at both ends, band at 60 % opacity. Sweet-spot marker: `--spacing-marker` circle,
  `--color-tint`, 2 px `--color-surface` ring.
- Line 3 (gap 4): end labels, caption-1 secondary, left and right ("mild" … "hot").
- No numbers, no handles, no hover or pressed state, not focusable; the row is one `role="img"` with the spoken label of
  AC-05-08 ("Heat: you enjoy mild to medium, sweet spot is medium. Still learning.").
- **Change animation** (A15): on the first visit after a change, band edges and marker slide from old to new positions
  (`--duration-band`, `--ease-standard`, once). The old extent stays visible as a 1 px dashed `--color-label-secondary`
  outline until the visit ends, so the change is readable without motion. Reduce Motion: no slide, the outline still shows.

### 5.14 Passport stamp

Custom (K13, K14, AC-06-07–AC-06-10). Grid of 4 columns, gap 12 horizontal / 16 vertical, cells centred.
- Stamp: `--spacing-stamp` circle, `--color-surface`, 3 px `--color-mango` border; flag emoji centred at title-1 size; no tilt, no shadow.
- Name under the stamp (gap 4): caption-2 600 `--color-label`, max 2 lines, centred, full name in the accessible label.
- Count badge "×3": top-trailing on the circle, min width 20, height 20, capsule, `--color-tint` fill, caption-2 700 `--color-on-tint`, shown when n ≥ 2.
- Outline stamp (Want to eat): same circle with a 2 px dashed `--color-mango` border, transparent fill, flag at 50 % opacity.
- Empty slot: circle with a 1 px dashed `--color-separator` border, nothing inside, `aria-hidden`. At most one row.
- New stamp: fades in `--duration-base` (A16); a light haptic where supported.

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
(width = margin to margin, value 25/50/75/100 %, `aria-label="Step {n} of 4"`). Large title per step, subtitle
subheadline secondary under it. Bottom action bar with the primary button (and the step's plain button). Content scrolls;
the bar stays. Answers persist per step (AC-01-03).

| Step | Elements (top to bottom) | States | Reference |
|---|---|---|---|
| 1 "Where's home?" | Group "Your name": text field "First name (optional)" (AC-01-08). Search field "Search places" (AC-01-05). Section "Selected" (removable rows, AC-01-07). Place list: rows "{flag} {name}" with trailing checkmark, IOC names (AC-01-06). Bar: Continue (disabled until a place is chosen) + plain "Skip for now". | empty, searching, selected, skipped note (AC-01-09) | [empty](design/reference/light/onboarding-1-home-empty.png), [selected](design/reference/light/onboarding-1-home-selected.png) |
| 2 "Your top 3 dishes" | Search field "Search dishes". Suggestions (≥ 2 characters): up to 5 rows (tile-sm, name, "{flag} {place}") + row "Find “{text}”" (AC-01-10). Chosen section: rows (tile-sm, name, place, up to 3 flavour word tags) with trailing remove button and swipe-to-delete (AC-01-11). Search field hides at 3 (AC-01-15). Bar: Continue (enabled at 3). | lookup pending: spinner + "Looking it up…" (AC-01-12); "Which one?" with a small bordered button per candidate (AC-01-13); "We couldn't find this dish" + plain Try again / Remove (AC-01-14) | [search](design/reference/light/onboarding-2-favs-search.png), [lookup](design/reference/light/onboarding-2-favs-lookup.png), [done](design/reference/light/onboarding-2-favs-done.png) |
| 3 "Anything you can't eat?" | Group "Allergies": 9 multi-select rows (Peanuts, Tree nuts, Shellfish, Fish, Dairy, Eggs, Gluten, Soy, Sesame). Group "Diet": Vegetarian, Vegan, Halal, No pork (AC-01-17, D5). Coverage footnote as row subtitle on Shellfish, Eggs, Soy when chosen (AC-01-19). Group "Skip ingredients": token field (AC-01-17). Footer: "Choosing none is fine." Bar: Continue. | none selected (valid), some selected | [no-gos](design/reference/light/onboarding-3-nogos.png) |
| 4 "How do you handle heat?" | Group "Heat": 5 single-select rows Not spicy, Mild, Medium (default), Hot, Extra hot, with 0–4 chili icons (`--color-chili`, `aria-hidden`) before the checkmark (D4). Group "Numbing": segmented control No numbing · A little (default) · Bring the tingle (AC-01-20). Bar: "Build my taste". | saving: button disabled with spinner + "Building your taste…" (≤ 2 s, AC-01-21, no overlay per option A); error: footnote "We couldn't save your answers. Try again." + Try again (AC-01-22) | [heat](design/reference/light/onboarding-4-heat.png) |

**Reveal** (O10, AC-01-21, AC-01-23): pushed with a fade, no back. Large title "{Name}, you're a…" (or "You're a…"); identity
tags as capsules (height 32, headline, `--color-tint-soft` / `--color-tint`), wrap, gap 8; section "Your favourites": three
rows (tile-sm, name, place); bottom action bar "Show my picks" → Today with Hungry selected and picks loading. No pop-in animation.
Reference for content: [reveal](design/reference/light/onboarding-reveal.png).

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
| 7 | Cook at home · Eat out segmented control, with the Mango marker | AC-02-09, AC-02-10; default by day/time, then remembered |
| 8 | Notes, footnote secondary, when they apply: "No dishes from home fit your rules right now." | AC-02-12; nothing Taste-of-home related when no home (AC-02-13) |
| 9 | 3 dish cards for the selected segment, stacked (5.7), 16 apart | T8, AC-02-04, AC-02-14 |

States:

| State | What shows | AC / ref |
|---|---|---|
| First open | Items 1–5; fits above the fold at 375 × 667 | AC-02-01 · [first open](design/reference/light/today-first-open.png) |
| Loading | Items 1–7 plus 2 placeholder cards; ready cards replace placeholders individually (no reordering) | AC-02-03 · [loading](design/reference/light/today-loading.png) |
| Picks | Cards fade in (`--duration-base`, all together) | A2 · [cook](design/reference/light/today-cook.png), [eat out](design/reference/light/today-eat-out.png), [card](design/reference/light/today-card.png) |
| Swapped | Card content cross-fades; "Swapped: {kind}" + Back; toast when the home pick moves segment | AC-02-21, AC-02-22 · [swapped](design/reference/light/today-swapped.png) |
| Eating | Eat this done state + "Stamped!" toast with Undo; level-up toast after it | AC-02-23, AC-06-04, AC-06-15 · [eating toast](design/reference/light/today-eating-toast.png) |
| Menu open | Card menu (5.10) | AC-02-26 · [menu](design/reference/light/today-card-menu.png) |
| Not for me | The card is replaced in place by the next eligible dish (cross-fade) + toast with Undo | AC-02-27, AC-04-11 |
| Empty | Content unavailable: "Nothing fits all your rules right now" + Bordered "Review my rules" (pushes My rules), replacing items 7–9 | AC-02-30, AC-07-16, T9 (copy fixed, B7) · [no picks](design/reference/light/today-no-picks.png) |
| Error | Content unavailable: "Couldn't load picks. Check your connection and try again." + "Try again"; hunger control stays usable | AC-02-31, T10 |
| AI reason pending | Template reasons visible; small inline spinner after "Why this" at most | AC-02-18, T11 (replaces [reasons busy](design/reference/light/today-reasons-busy.png)) |

Keyboard and gesture-free use (AC-02-32): every card control is a button in tab order; swap row scrolls with focus.

### 6.4 Recipe (pushed from a card or a Liked row; features 08, 02)

Inline title = dish name (truncates in the bar; the full name repeats as title-2 at the top of the content). Trailing
bar button Share. Tab bar hidden; bottom action bar with Eat this (same states as the card, AC-02-29). Order:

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
card deck with the Crave star on the top card, action row (Wouldn't order · No impression · Would order), tab bar.
Fits without scrolling at 375 × 667 (the card shrinks; 5.8). Labels only: no caption, tip or tooltip anywhere on this screen.

| State | What shows | AC / ref |
|---|---|---|
| Batch | Top card + peek, Crave star on the top card, progress n of N (10 onboarding, 5 later) | AC-03-06, AC-03-08, AC-03-12 · [start](design/reference/light/swipe-start.png), [mid](design/reference/light/swipe-mid-batch.png) |
| Dragging | Card follows, the direction's label fades in (down: "No impression", grey, top-centre); star and edge labels fade out | AC-03-07 · [dragging](design/reference/light/swipe-dragging.png) |
| First batch ever | Faint edge labels on the card's four edges, this batch only | AC-03-35 |
| Recap | After the last card: the batch recap (5.8a); Done applies the batch and opens Picks Refreshed (the reveal after the onboarding batch) | AC-03-17, AC-03-33, AC-03-34, AC-01-25 |
| Detail | Dish detail sheet, medium detent | AC-03-15, AC-03-16 · [detail](design/reference/light/swipe-detail-sheet.png) |
| Enrichment pending | Catalog text at once, updates in place (cross-fade) | AC-03-22, S11 (replaces [enriching busy](design/reference/light/swipe-enriching-busy.png)) |
| Save failed | Card returns to top (spring back) + toast "Couldn't save that swipe. Try again." | AC-03-23 |
| Out of cards | Content unavailable: "You've seen everything for now. New dishes arrive tomorrow." + Bordered "Back to Today" | AC-03-20 · [out of cards](design/reference/light/swipe-out-of-cards.png) |
| Reduce Motion | No rotation, no fly: card fades out, next fades in (`--duration-base`); recap per section 7 row 4 | AC-03-10 |

### 6.6 Picks Refreshed (option A; features 03, 05)

Trigger: "Done" on the batch recap (5.8a) is saved (AC-03-17). Sequence, no interstitial:
1. The recap's Done button shows its saving state.
2. A sheet presents at the **large** detent within 1.5 s of Done (system sheet motion, `--duration-sheet`).
3. Sheet content, top to bottom, padding 16: sparkles icon 28 `--color-mango` (`aria-hidden`); title "Picks refreshed"
   (title-1, gap 8); 1–2 change lines, body (AC-03-18), naming dishes or taste-profile tags, or "Your taste is steady.
   Your picks are still a good fit."; buttons at the bottom: "See new picks" (Prominent) and "Keep swiping" (Bordered), gap 12.
4. No animation beyond the sheet itself (the band slide is retired with the bands, 2026-12-23). Reduce Motion: the sheet
   appears with a fade.
5. "See new picks" opens Today and refreshes picks; "Keep swiping" (or dismissing the sheet) starts the next batch.
6. The My Taste tab gets the badge (AC-03-19).

Accessibility: focus moves to the title; the change lines are read in order.
Content reference (not look): [sheet](design/reference/light/picks-refreshed-sheet.png); the [calculating](design/reference/light/picks-refreshed-calculating.png) overlay is not built.

### 6.7 Feedback sheet (feature 04)

Medium-detent sheet (K10, AC-04-01–AC-04-09), opened only from a Recently eaten row (never on app open). Title "How was the {dish}?" (title-2), subtitle "It helps us pick better
next time." (subheadline secondary, gap 4), then three full-width Bordered buttons, gap 12, height `--spacing-button`:
"Crave" (star), "Would order" (heart), "Wouldn't order" (hand.thumbsdown, destructive text colour). No prominent
button: the answers carry equal weight. Wouldn't order → the same sheet shows "What didn't work?" (headline), toggle chips
Too spicy, Too sweet, Has something I don't eat, Not the version I know, Don't show again (wrap, gap 8), and "Done" (Prominent, always enabled). Dismissing
stores nothing (AC-04-03). Toasts per AC-04-16 / AC-04-08. References: [sheet](design/reference/light/feedback-sheet.png),
[reasons](design/reference/light/feedback-not-for-me-reasons.png).

### 6.8 My Taste (features 05, 06)

Large title "My Taste"; trailing bar button Settings (gear, "Settings"). Order:

| Order | Section | Spec | AC / ref |
|---|---|---|---|
| 1 | Identity card | `--color-tint` card, `--radius-card`, padding 20, text `--color-on-tint`. Level capsule (height 24, `--color-mango` / `--color-on-mango`, caption-1 600) "Level 4 · Wanderer"; name title-1 (gap 8; absent without a name); up to 2 taste-profile tags (AC-05-01, AC-05-28) as capsules (height 28, subheadline 600, `--color-on-tint` text on `on-tint` at 16 % mix, gap 6, wrap); stats subheadline "9 dishes · 7 places"; home footnote "Home: {flag} {place}"; progress bar (track `on-tint` at 24 % mix, fill Mango) + caption footnote "4 more places to Navigator" (none at the top level). Whole card is a button "Share your taste" → share sheet (AC-05-04). | AC-05-01–04, AC-05-26 · [my taste](design/reference/light/mytaste.png), [new user](design/reference/light/mytaste-new-user.png) |
| 2 | Taste profile (was "Your comfort zone"; band rows retired 2026-12-23) | Prominent header "Taste profile". **Tag group**: one row per tag, at most 5 (`TAG_MAX_SHOWN`), in the order of AC-12-19. Row padding 12 16: line 1 the tag name (headline `--color-label`, named after the food, wraps, never truncated) and, trailing, a plain button "Not right" (subheadline `--color-tint`, 44 target, name "Not right: {tag}"); line 2 (gap 4) the 2–3 example dishes the user answered, Crave first, footnote `--color-label-secondary`, joined by " · ", each Crave dish led by a filled star in `--color-pea-text` (`aria-hidden`; the row reads "crave" before that dish). Rows are not tappable. "Not right" removes the row with a `--duration-base` cross-fade (motion 5) and shows the toast "Tag hidden." with Undo (5.11). **Starting-dishes fallback** (no tag qualifies): the same group lists the user's starting dishes (the three onboarding favourites and any Crave answers, as in AC-01-21) as rows with `tile-sm`, name and "{flag} {place}", under a form-style header "Starting dishes"; no "Not right". **Food rules part**: form-style header "Food rules" (8 below the tag group), then a group with one row: title the rules in short form, safety first: diet and allergies, then ingredients the user doesn't eat, spice level in words last ("Vegetarian · No peanuts · Skip cilantro · Medium heat", or "No rules set"; AC-05-13, AC-05-29; owner decision 2026-12-24), body, wraps to 2 lines; chevron → My rules; name "Food rules: {summary}". No dimension, score, band or sweet spot anywhere. Hidden before onboarding. | AC-05-13, AC-05-28, AC-05-29, AC-12-19, AC-12-20 |
| 3 | My dishes | Prominent header "My dishes". Group of 3 rows: Liked (heart, `--color-matcha-text`), Want to eat (bookmark, `--color-tint`), Not for me (xmark, `--color-chili-text`); trailing count (body secondary) + chevron → List screen. No No impression row. | AC-05-17 · [ledger](design/reference/light/mytaste-ledger-open.png) (content only) |
| 4 | Food passport | Prominent header with trailing "See all" (when > 8 stamps); stamp grid of the latest 8, then at most one row of empty slots; empty: footnote "Tap Eat this on a pick to collect your first stamp." + one empty row | AC-06-07, AC-06-08 · [passport](design/reference/light/mytaste-passport.png) |

States: loading (placeholder card + groups); error "Couldn't load your taste." + Try again; cached read-only with a
footnote "Couldn't refresh" under the title (AC-05-25). Opening the tab clears its badge (AC-05-24).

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

### 6.10 Group recommendations (placeholder; built next round, feature 10)

To be specified in full before the group sprint. Already fixed by this spec: the entry point is a Bordered "Eat with
others" button at the end of Today (hidden in v1); the lobby (invite link, 6-character code, member rows with display
names only, AC-10-01–04) is a pushed screen built from grouped lists; host controls reuse the two segmented controls;
group picks reuse the dish card (5.7) plus a Fits tag "Fits everyone's rules" and one footnote line per member
(AC-10-09); "Nothing fits everyone's rules right now." uses the content unavailable view (AC-10-10); "Did you eat {dish}?"
is a confirmation dialog (AC-10-11). No new tokens are expected.

## 7. Motion

Seven custom motions are kept (the prototype had 23; audit section 12). Everything else is a system-style transition
(push, sheet, fade). Under `prefers-reduced-motion: reduce`, `globals.css` cuts every animation and transition to 1 ms,
and each motion below states what replaces it.

| # | Motion | Duration / easing | Reduce Motion | Audit |
|---|---|---|---|---|
| 1 | Swipe drag follow + rotation (±12°), fly-off, spring back | follow live; `--duration-swipe`; `--duration-spring` `--ease-sheet` | No rotation; fade out / fade in | A9, AC-03-10 |
| 2 | Drag label fade-in (with the Crave star and first-batch edge labels fading out in step) | proportional to distance | Same (opacity only) | A10, AC-03-07, AC-03-35 |
| 3 | Next card moves up | `--duration-swipe` | Fade in | A11 |
| 4 | Recap row lift, follow and drop; menu or star move between piles (replaces the retired tolerance band slide) | lift `--duration-fast`; follow live; drop and move `--duration-base`, `--ease-standard`; release outside a pile returns in `--duration-spring`, `--ease-sheet` | No transitions: the shadow appears at once, the row follows the pointer (direct manipulation), and drop, return and moves are instant | AC-03-33 |
| 5 | Content cross-fade (AI reason, swap, enrichment, Not for me replacement, picks appear, last card → recap, hidden tag row) | `--duration-base` | Instant swap | A2, A3, A5 |
| 6 | Placeholder pulse | 1.2 s loop | Static | A4 |
| 7 | Toast in / out | `--duration-base` | Fade only | A18 |

System-style transitions: push/pop (slide 100 % / 30 % parallax, `--duration-sheet`, `--ease-sheet`), sheet present,
dialog fade + scale from 1.05, menu scale from 0.9, segmented selection slide, progress fill.
Push/pop is built with React's `<ViewTransition>` (issue 220): `src/ui/nav-direction.ts` holds the screen stack
(which screen is pushed from which), and only an in-app navigation one level deeper (push) or back up (pop) slides;
a tab switch, a flow step, browser Back/Forward and Reduce Motion start no transition at all (instant), and the tab
bar holds still while the screen above it slides. Haptics where supported
(`navigator.vibrate`): 10 ms on swipe commit, 30 ms on Eat this, 10 ms on a new stamp (A23).

## 8. Accessibility

- WCAG 2.2 AA: contrast pairs are machine-checked (section 4.2); 44 × 44 targets; focus visible; no information by colour alone.
- Every gesture has a button: swipe actions, swipe-to-delete (visible remove or Edit), sheet dismiss (Done / Escape).
- Screen reader text: origin "Origin: {place}"; taste tag rows read the tag, then the example dishes ("crave" before a Crave dish); flavour dots as words; stamps "{dish}, {place}, eaten 3 times"; Taste of home marker per AC-02-10; badge ", new".
- Native-script names carry `lang` (BCP 47 from enrichment).
- Live regions: toasts (`polite`); loading containers `aria-busy`; Picks Refreshed moves focus to its title.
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
| Openness score | never shown (raised by Crave and Would order answers) |
| Consumption event | "Eat this" → "Stamped!" |

Never on screen: scores, percentages, "algorithm", "AI", "model", "exotic", "strange", "weird", "bizarre",
"surprisingly", "acquired taste", "safe", "allergen-free", "guaranteed" (AC-07-15).

## 10. Visual PR gate (definition of done for UI)

A pull request that adds or changes UI is not done until its description has, in the "UI changes" section of the PR template:
1. **Screenshots of the app** for every screen and state it touches, at 390 × 844, light and dark, 1x, placed **next to the
   matching prototype reference** from `docs/design/reference/` (same screen and state) so the reviewer can compare content and order.
2. **Token check output**: `node docs/design/check_tokens.mjs` (also part of `npm test`), with 0 problems.
3. **Intentional differences**: a list of every visible difference from the reference, each with the audit row, AC or section here that causes it.
4. The reviewer opens the screenshots before approving.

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
| Use Chili / Pea / Matcha only for Wouldn't order / Crave / Would order | Use action colours for decoration |
| Animate only the seven motions in section 7 | Add pop-ins, bounces, wobbles or celebration effects |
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
| Custom motions | 23 | 7 |
| Overlays before the payoff | 2 (3.4 s and 4.6 s) | 0 |
| Captured prototype states | 52 | 18 screens + 7 overlay components (every captured state maps to one of them or is removed in 2.3) |
