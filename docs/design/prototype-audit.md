# Prototype audit: what to keep, simplify or remove for the iOS-native rebuild

| | |
|---|---|
| Status | Draft for owner approval. `docs/DESIGN.md` is written only after this list is approved. |
| Date | 2026-12-17 |
| Inputs | Prototype `_backup_2026-12-17/pkg/prototype/flavor-hunter-prototype.html` (served and driven in Chromium, never read as text), old spec `_backup_2026-12-17/design.md` v2.1, [`../PRD.md`](../PRD.md), [`../decisions.md`](../decisions.md) |
| Evidence | Reference screenshots in [`reference/light/`](reference/light/) and [`reference/dark/`](reference/dark/) (390 × 844 pt, 2× pixels). Computed tokens and component styles in [`prototype-tokens.json`](prototype-tokens.json). |
| Scripts | [`capture_prototype.mjs`](capture_prototype.mjs) (screenshots), [`extract_prototype_tokens.mjs`](extract_prototype_tokens.mjs) (tokens). Run from a scratch folder; see the header of each script. |

---

## 中文摘要（给产品负责人）

**这份文件是什么：** 我把旧原型里每一个页面、每一个组件、每一个动画都列了出来，每一行给出一个建议：**保留**、**简化**或**删除**，并写明换成 iOS 原生的什么样子、为什么。你批准（或修改）这份清单之后，我才会写正式的 `docs/DESIGN.md`。

**总体结论：**
- **功能一个都不删。** 你要求保留的全部功能（引导 4 页、Today 的饥饿程度、在家做 / 出去吃 3+3、家乡味保证、"Why this"、换一道、Eat this、Swipe 10 张一批和撤销、Picks Refreshed、My Taste、Passport、吃后反馈）都标为"保留"或"简化"。
- **要删的主要是"装饰"**：粗黑描边加错位硬阴影的"贴纸风"、点点背景、歪着放的标签和卡片、漂浮的 emoji、旋转的轨道动画、弹跳出现的动画、两套自定义字体。这些换成 iOS 系统字体、系统导航栏、系统标签栏、系统弹出面板（sheet）和系统按钮样式。
- **餐厅层全部去掉**：Eat out 卡片上的"Find a spot"定位按钮、My Taste 列表里的"Find"链接、旧设计里的距离 / 营业状态 / 价格 / "15 分钟内"等筛选、"需要开启定位"和"附近都关门了"这两个状态。Eat out 卡片本身保留。
- **一处需要你确认：** 出去吃卡片上的"Easy to find / Harder to find"（这道菜在外面好不好找）是菜本身的属性，不需要餐厅数据。我建议保留，但它听起来有点像餐厅功能，请你拍板。

**原型和旧设计文档不一致、需要你决定的地方（第 13 节）：** 例如 Swipe 右滑在原型里叫 **Like**，在旧设计、PRD 和你的清单里叫 **Want to try**；"口味舒适区"色带在旧设计里有、在原型代码里写了但页面上没显示；原型少了 PRD 要求的"不吃猪肉"规则；部分地名（Taiwan、Hong Kong）不符合你定的奥运命名规则。

**Picks Refreshed（刷完 10 张后的"推荐已更新"时刻）给你三个方案（第 10 节），我推荐方案 A：**
- **A. 系统面板 + 一条色带动画：** 第 10 张滑完，进度条走满，系统标准面板从底部升起，写着"Picks refreshed"和 1–2 句变化说明，面板里有一条口味色带从旧位置滑到新位置（唯一的自定义动画，0.6 秒）。清楚、直观、实现简单。
- **B. 1 秒左右的"正在更新"过渡页 + 面板：** 先显示一个简洁的进度圈和 6 根口味柱从旧值变到新值，再弹出面板。更有"它在为我计算"的感觉，但每次要多等约 1 秒，动画也多一些。
- **C. 不弹窗，原地提示：** 进度条走满后，在 Swipe 页面顶部出现一张小卡片"Picks refreshed · 你开始喜欢酸味了"，配"看新推荐"按钮，Today 标签上出现小红点。最省动画，但用户可能看漏，和"要清楚"的要求有冲突。

**我还发现的原型小问题（第 14 节）：** 计算动画里的文字被挤成一行一个词（CSS 类名冲突）；饥饿程度下面的说明文字、Swipe 的"4 of 10"文字、第一次使用的手势提示、口味色带都在代码里有、页面上没显示；深色模式下身份卡、计算动画和结果页仍是浅色硬编码。

---

## 1. How to read this audit

- **Keep**: build it as the prototype shows it (behaviour and content), restyled only by the global changes in section 2.
- **Simplify**: keep the job it does, replace the custom look or motion with the named iOS-native pattern.
- **Remove**: do not build. Each removal says whether it is decoration, restaurant layer or dead code.
- Screenshot links: **L** = light, **D** = dark, both at 390 × 844. AI text in the screenshots ("Why this", recipes) is placeholder output from a stub; judge layout, not wording.
- "iOS-native" on the web means: the system font stack, Apple Human Interface Guidelines sizes and patterns, built in Next.js. The SwiftUI app later maps each row to the named UIKit/SwiftUI component directly.
- Source of truth after approval: for *looks*, the new `DESIGN.md` (this audit deliberately changes the prototype's look); for *scope*, the PRD and the Scope section of `DESIGN.md`. The prototype screenshots stay as the reference for **content, order and states**, not for styling.

## 2. Global visual system

| # | Item | Shot | Decision | iOS-native replacement | Reason |
|---|---|---|---|---|---|
| G1 | Fonts: Bricolage Grotesque 800 (titles), Instrument Sans (UI), Google Fonts download | [L](reference/light/today-cook.png) | Simplify | System font stack `-apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif` (SF Pro on Apple devices). Native scripts fall back to the system (PingFang, Hiragino, Noto). | Owner direction. Removes a network font load and two licences; SF Pro is what iOS users expect. |
| G2 | Type scale: 20 distinct sizes measured (10.5–66 px), 5 weights | [tokens](prototype-tokens.json) | Simplify | Apple text styles only: Large Title 34, Title 1 28, Title 2 22, Title 3 20, Headline 17 semibold, Body 17, Callout 16, Subheadline 15, Footnote 13, Caption 1 12, Caption 2 11. Respect browser font scaling (Dynamic Type later). | Fewer sizes, predictable hierarchy, maps 1:1 to SwiftUI `.font(.title2)` etc. |
| G3 | Brand colours: Ube `--brand #5B3A8C / #B9A2E6`, Mango `--accent #FFB627 / #FFC24F`, Chili, Matcha, Butterfly pea | [tokens](prototype-tokens.json) | Keep | Ube becomes the app **tint** (accent colour). Mango only for Taste of home and stamps. Chili / Butterfly pea / Matcha only for Nope / Curious / Want to try. Light and dark values as measured. | Identity lives in a few colours, used with meaning (design.md 5.1 rule kept). |
| G4 | Warm neutral surfaces (`--surface #FFFDF9`, `--surface-raised`, `--line`, `--band`) and their dark versions | [L](reference/light/mytaste.png) · [D](reference/dark/mytaste.png) | Simplify | iOS semantic colours: `systemGroupedBackground`, `secondarySystemGroupedBackground`, `label`, `secondaryLabel`, `separator`. Optionally a very light warm tint; decided in DESIGN.md with a contrast check. | Native look and correct dark mode for free. |
| G5 | "Sticker" style: 2 px near-black borders (`--edge`) and hard offset shadows (`3px 4px 0`, `4px 6px 0`) on cards, buttons, sheets, toasts, tab bar | [L](reference/light/today-card.png) | Remove | Borderless cards on grouped background; shadow only on floating things (system sheet, swipe top card) using a soft system-like shadow. | Purely decorative; the single strongest non-iOS signal. |
| G6 | Dotted background pattern on `body`, cover and overlays | [L](reference/light/onboarding-3-nogos.png) | Remove | Plain system background. | Decorative. |
| G7 | Tilted elements: rotated stickers, tags, tiles, stamps, emoji (−12° to +8°) | [L](reference/light/mytaste.png) | Remove | Everything axis-aligned. | Decorative; tilted text is harder to read. |
| G8 | Corner radii: 16 distinct values (3–42 px, 50 %, 999 px) | [tokens](prototype-tokens.json) | Simplify | Three radii: 10 (controls, fields, chips), 16 (cards, list groups, continuous corners), capsule (tags, pill buttons). Sheets use the system radius. | Consistency; matches iOS inset grouped lists. |
| G9 | Spacing: 18 distinct paddings, screen margin 18 px | [tokens](prototype-tokens.json) | Simplify | 4-pt grid (4, 8, 12, 16, 20, 24, 32), screen margin 16 (iOS default; 20 on large phones). | Matches the system layout margins. |
| G10 | Per-dish colour wash: whole card tinted by a hue from the dish's region, plus a large circle | [L](reference/light/today-cook.png) | Simplify | Neutral card; the hue survives only on the dish image tile (the emoji placeholder square). | Keeps visual variety where the photo will go; removes the "every card is a poster" look. |
| G11 | Emoji as dish imagery (rotated, with drop shadow) | [L](reference/light/today-card.png) | Keep | Emoji in a rounded-square image tile, upright, no shadow, until real photos exist. | Placeholder that already works across cuisines. |
| G12 | Emoji used as UI icons in labels (👋, 🔄, 🍳, 🛵, ⚠️, 🌿, 🫧, 👅, 🧺…) | [L](reference/light/today-cook.png) | Simplify | Line icons: SF Symbols in the SwiftUI app; on the web an open icon set drawn in the SF style (SF Symbols' licence covers Apple-platform apps only). Emoji stay only for food and flags. | Emoji chrome reads as playful-custom, not native, and varies by platform. |
| G13 | Custom 2.2-stroke SVG icon set (bowl, cards, compass, x, heart, undo…) | [L](reference/light/swipe-start.png) | Simplify | Same as G12. Tab icons: `fork.knife`/bowl, `rectangle.stack`, `person.crop.circle` or compass equivalent, filled when selected. | One consistent icon family. |
| G14 | Flag emoji always paired with region text, screen-reader text "Origin: …" | [L](reference/light/today-card.png) | Keep | Same, as footnote text. | Accessibility rule from design.md 5.4 / 14. |
| G15 | Dark mode follows `prefers-color-scheme`; `:root[data-theme]` can force a theme | [D](reference/dark/today-cook.png) | Keep | Follow the system setting. Fix the hard-coded light colours listed in section 14. | PRD accessibility; iOS default behaviour. |
| G16 | Focus ring `3px solid brand`, `:focus-visible` | n/a | Keep | Visible focus ring in the tint colour (web keyboard users). | Accessibility (WCAG 2.2 AA). |
| G17 | Global reduced-motion override (`animation-duration: 1ms`) | n/a | Keep | Respect Reduce Motion; every remaining animation states its reduced-motion fallback (section 12). | PRD accessibility. |

## 3. App shell and navigation

| # | Item | Shot | Decision | iOS-native replacement | Reason |
|---|---|---|---|---|---|
| N1 | Bottom tab bar: 3 tabs (Today, Swipe, My Taste), pill highlight on the active tab, 2 px dark top border, 68 px | [L](reference/light/today-cook.png) · [D](reference/dark/today-cook.png) | Simplify | UITabBar-style: translucent material background, hairline top separator, 49 pt + safe area, icon above label, selected item in tint colour, no pill. | Owner direction; standard tab bar. |
| N2 | Mango dot on My Taste after a Picks Refreshed or a new stamp | [L](reference/light/swipe-after-refresh-tab-dot.png) | Keep | Standard tab badge (small dot badge, no number). | Tells users something changed (design.md 6). |
| N3 | Screen headers: custom top bar, 30 px Bricolage title, icon buttons | [L](reference/light/swipe-start.png) | Simplify | UINavigationBar with a **large title** that collapses to an inline title on scroll; trailing bar buttons (Undo on Swipe, Settings on My Taste). | Standard navigation bar. |
| N4 | Today greeting line "Evening, Maya 👋" with the clock "Fri, 6:30 pm" | [L](reference/light/today-cook.png) | Simplify | Large title "Today"; one subheadline line below with greeting and day ("Friday evening"). No live clock. | Less chrome; design.md 7.1 shows only title + day/time. |
| N5 | Pages stay one route; sheets for detail, settings, passport | n/a | Simplify | Push navigation for depth (Recipe, Settings, My rules, Passport, ledger lists); sheets only for short tasks (feedback, dish detail, explain, confirmations). | iOS convention: push for content, sheet for a focused task. |

## 4. Cover and onboarding (4 screens)

| # | Item | Shot | Decision | iOS-native replacement | Reason |
|---|---|---|---|---|---|
| O1 | Cover: purple full screen, floating emoji cloud, tilted badge, giant title with hard text shadow, "Start the hunt" | [L](reference/light/cover.png) | Simplify | Plain welcome screen: app name (Large Title), one-line promise, one prominent button. Sign-in (PRD feature 09) attaches here later. | Keep the first impression and the promise; drop decoration. |
| O2 | 4-segment step bar | [L](reference/light/onboarding-1-home-empty.png) | Simplify | Navigation bar with Back and a thin progress view (or "Step 1 of 4" footnote). | Standard. |
| O3 | Step 1 "Where's home?": optional first name, country search, selected chips, full country list with checkmarks, multiple homes, "Skip for now" | [L](reference/light/onboarding-1-home-empty.png) · [L](reference/light/onboarding-1-home-selected.png) | Simplify | Inset grouped form: name text field; searchable list (search field in the navigation bar) with checkmark rows; a "Selected" section on top; "Skip for now" as a plain button. | Same job, native list and search. |
| O4 | Step 2 "Your top 3 dishes": type-ahead search over the catalog, suggestion list, "Find this dish" AI lookup, selected dish cards with flavour chips and remove | [L](reference/light/onboarding-2-favs-search.png) · [L](reference/light/onboarding-2-favs-done.png) | Simplify | Search field with suggestion rows; chosen dishes as list rows (image tile, name, region, up to 3 small flavour tags) with swipe-to-delete and a visible remove button. | Keeps free entry; native rows instead of tilted cards. |
| O5 | AI lookup in progress / not found / error / "Which one?" choices (pending dish card) | [L](reference/light/onboarding-2-favs-lookup.png) | Keep | Same states as a list row: spinner + "Looking it up…", "We couldn't find this dish", Try again, choice buttons. | Needed states (PRD feature 08). |
| O6 | Step 3 "Anything you can't eat?": allergy chips (9), diet chips (3), "Skip" ingredients text field | [L](reference/light/onboarding-3-nogos.png) | Simplify | Inset grouped list with multi-select checkmark rows under "Allergies" and "Diet"; ingredient skips as a text field that adds removable tokens. Add the missing **No pork** rule (PRD: 13 rules). | Native multi-select; safety rules must be unambiguous. |
| O7 | Step 4 "How do you handle heat?": 5 tiles (Not spicy … Extra hot) with chili emoji; Numbing chips (No numbing / A little / Bring the tingle) | [L](reference/light/onboarding-4-heat.png) | Simplify | Single-choice list with checkmarks for heat (chili count as a trailing glyph); numbing as a segmented control. | Same choices, native controls. See D4 for 4 vs 5 levels. |
| O8 | "✨ Build my taste" button (Mango) | [L](reference/light/onboarding-4-heat.png) | Simplify | Prominent button in tint colour, label "Build my taste". | One primary button style. |
| O9 | "Building your taste" overlay: orbiting dish emoji, spinning ring, pulsing rings, wobbling bowl, narrated steps, jittering flavour bars, counting "1,765 dishes fit you" (4.6 s, skippable) | [L](reference/light/onboarding-building-taste.png) · [D](reference/dark/onboarding-building-taste.png) | Simplify | Same treatment as the chosen Picks Refreshed option (section 10): A → no overlay, go straight to the reveal; B → short progress screen (≤ 1.2 s). | Mostly decorative motion; the narrated steps are the only informative part. |
| O10 | Reveal "Maya, you're a…": Mango full screen, identity tags popping in, 3 dish emoji, "Show my picks" | [L](reference/light/onboarding-reveal.png) | Simplify | Final onboarding page (or full-screen cover) on the system background: title, identity tags as capsules, "Show my picks" button. No pop-in. | Keeps the payoff moment; removes decorative motion. |

## 5. Today

| # | Item | Shot | Decision | iOS-native replacement | Reason |
|---|---|---|---|---|---|
| T1 | "How hungry are you?" title + 3 hunger tiles (emoji, label; selected tile purple, tilted, hard shadow) | [L](reference/light/today-cook.png) · [L](reference/light/today-hunger-peckish.png) | Simplify | UISegmentedControl: Peckish · Hungry · Starving (Hungry default), section title above. | Owner direction; design.md 7.1 already specified a segmented control. |
| T2 | Hunger helper line ("A proper meal, nothing too heavy") | not rendered | Keep | Footnote under the segmented control, text per level from design.md 7.2. | Explains what the level changes; coded in the prototype but not shown (section 14). |
| T3 | "Show my picks" → "Refresh picks" button | [L](reference/light/today-first-open.png) · [L](reference/light/today-cook.png) | Simplify | Prominent button first; after the first tap a bordered (secondary) button "Refresh picks". No emoji. | Same behaviour, native styles. |
| T4 | First-open state (only controls; spec line "Tell us how hungry you are and we'll pick 6 dishes.") | [L](reference/light/today-first-open.png) | Keep | Controls plus the one-line hint from design.md 7.8. | Hint is in the spec, missing in the prototype. |
| T5 | Loading: skeleton card (pulsing) | [L](reference/light/today-loading.png) | Keep | Redacted placeholder cards (shape of the real card), gentle shimmer or static under Reduce Motion. | PRD speed requirement: show progress within 2 s. |
| T6 | "Your picks" section header | [L](reference/light/today-cook.png) | Keep | Section header (Title 3). | |
| T7 | Cook at home / Eat out toggle (custom pill with emoji, Mango dot on the side holding the Taste of home pick, remembered choice, time-of-day default) | [L](reference/light/today-cook.png) · [L](reference/light/today-eat-out.png) | Simplify | UISegmentedControl "Cook at home · Eat out"; the Taste of home marker stays as a small Mango dot or house glyph in the segment label, with accessible text "has your taste of home pick". Keep default rule and memory. | Owner keeps the 3 + 3 picks; the guarantee must stay visible. |
| T8 | Picks shown as a vertical stack of 3 full-width cards | [L](reference/light/today-cook-full.png) | Keep | Vertical scroll list of cards. | Prototype v4 already replaced the carousel; good for one-hand reading. |
| T9 | Empty state "Nothing fits all your no-gos right now. Loosen a filter in My Taste settings…" | [L](reference/light/today-no-picks.png) | Simplify | ContentUnavailableView style (icon, title, one line, button "Review my rules" that opens My rules). Fix wording: rules live in "My rules", not settings. | Native empty state; correct pointer. |
| T10 | Error state "Couldn't load picks… Try again" (design.md 7.8) | not in prototype | Keep | ContentUnavailableView with "Try again". | PRD: AI and network failures must not break the screen. |
| T11 | "Why this" AI reasons loading: centred floating "Writing why these fit you…" loader with steaming pot | [L](reference/light/today-reasons-busy.png) | Simplify | Non-blocking: template reason shows at once; AI reason replaces it with a plain cross-fade. At most a small inline spinner next to "Why this". | The centred popup covers the card it is waiting for. |
| T12 | Toast "Your taste of home pick is now in Cook at home." after a swap moves the guarantee | [L](reference/light/today-swapped.png) | Keep | Toast (component C4). | Guarantee must never become invisible (design.md 7.6). |
| T13 | Eat out states "Turn on location…" and "Most spots near you are closed now" (design.md 7.8) | not in prototype | Remove | none | Restaurant layer (section 11). |

## 6. Dish card (Today)

| # | Item | Shot | Decision | iOS-native replacement | Reason |
|---|---|---|---|---|---|
| C1 | Card container: tinted per region, 26 px radius, 2 px border, hard shadow | [L](reference/light/today-card.png) · [D](reference/dark/today-card.png) | Simplify | Card on `secondarySystemGroupedBackground`, radius 16, no border, no shadow; hue only on the image tile (G10). | Global changes G5, G10. |
| C2 | Origin pill: flag + region ("🇵🇭 Philippines") | [L](reference/light/today-card.png) | Simplify | Footnote text line with flag, no pill background. | Same content, less chrome. |
| C3 | Context tag (one of): 🏠 Taste of home (Mango), 🧭 New for you (blue), 💜 You loved this (purple); rotated, bordered | [L](reference/light/today-card.png) · [L](reference/light/today-eat-out-card.png) | Simplify | Small capsule tag, upright, no border; Taste of home in Mango with dark text, the others in their tint at low opacity. Priority order from design.md 7.4. | The tag carries the guarantee; the tilt does not. |
| C4 | Dish emoji "bowl", rotated, top-right | [L](reference/light/today-card.png) | Simplify | Image tile (G11), fixed size, top-trailing or leading. | |
| C5 | Dish name, 28–42 px Bricolage 800, size depends on length | [L](reference/light/today-card.png) | Simplify | Title 2 bold, wraps to 2 lines. | One size; system font. |
| C6 | Native-script name line (from AI enrichment), language-tagged | not shown (stub returns no native names) | Keep | Subheadline under the name, `lang` attribute set. | PRD rule 8: every culture at full size. |
| C7 | One-line description | [L](reference/light/today-card.png) | Keep | Body / Subheadline, up to 3 lines. | |
| C8 | Meta line, Cook: "⏱️ 35 min · Easy" or "🧺 5 key ingredients · Easy" | [L](reference/light/today-card.png) | Keep | Footnote with small icons. | Effort and time drive the decision. |
| C9 | Meta line, Eat out: "📍 Easy to find / Findable / Harder to find" (dish-level availability in US restaurants, not restaurant data) | [L](reference/light/today-eat-out-card.png) | Keep (owner check) | Footnote, wording without the pin icon, e.g. "Easy to find" with a fork icon. | Uses only dish data; the decision removes restaurant data, not this. Owner to confirm. |
| C10 | "Why this:" box with dashed brand border | [L](reference/light/today-card.png) | Simplify | Plain paragraph, bold "Why this" lead-in, no box. Writing rules from design.md 7.5 unchanged. | Content is the core trust feature; the frame is decoration. |
| C11 | Flavour block: up to 5 rows (emoji, name, 5-dot meter, note "just right ✓" / "bolder than usual") | [L](reference/light/today-card.png) | Simplify | Compact list, max 3 rows on the card (the dimensions with a note first), full list in the dish detail; dots in system colours; notes stay as words. | Dense; the note ("just right") is the useful part. |
| C12 | Texture chips (Crunchy, Saucy…) | [L](reference/light/swipe-start.png) | Simplify | Move into the dish detail; one texture word may join the description line. | Card height; low decision value. |
| C13 | Diet chips: ✓ Dairy-free, ⚠️ Has meat, ⚠️ Gluten, "? ask" states | [L](reference/light/today-card.png) | Keep | Small tags with symbol + word (never colour alone): checkmark / warning / question. | Dietary safety is a hard rule. |
| C14 | Notes "Check with the cook: …" (hidden ingredients) and eligibility notes | not in captured cards | Keep | Footnote with warning symbol. | Safety. |
| C15 | **Eat this** primary button; after tap "✓ Eating this" (Matcha) for the rest of the day | [L](reference/light/today-card.png) · [L](reference/light/today-eating-toast.png) | Keep | Prominent button in tint; done state green with checkmark, disabled. | Only way to log a meal (PRD rule 5). |
| C16 | Recipe button (round, book icon) → flips the card to the recipe | [L](reference/light/today-card.png) | Simplify | Bordered button "Recipe" that **pushes** a Recipe screen (section 7). No flip. | Native navigation; fewer custom animations. |
| C17 | Find a spot button (round, pin icon, Eat out only; opens Google Maps search) | [L](reference/light/today-eat-out-card.png) | Remove | none | Restaurant layer (section 11). |
| C18 | ⋯ overflow → custom popover menu: Not for me, Too spicy, Too mild, Too heavy, Save for later, Share, Report this reason | [L](reference/light/today-card-menu.png) | Simplify | Native menu (UIMenu / context menu) from a ⋯ button; destructive styling for Not for me; Share opens the system share sheet. | Same actions, native control. |
| C19 | "Swap for something" label + horizontally scrolling chips (up to 4 of Spicier, Milder, Lighter, Heartier, Quicker, Veggie, Something new) | [L](reference/light/today-card.png) | Keep | Bordered capsule buttons in a horizontal row. | Fast correction of a near miss (PRD metric "swap use"). |
| C20 | Swapped state: "⇄ Swapped: spicier" + "‹ original dish" back link; card content replaced | [L](reference/light/today-swapped.png) | Keep | Footnote line with back button "Back to Adobo". | One-level swap model from design.md 7.6. |
| C21 | Swap animation: Y-axis card flip (350 ms) | [L](reference/light/today-swapped.png) | Simplify | Cross-fade of the card content (200 ms); none under Reduce Motion. | Owner: fewer custom animations. |
| C22 | Toasts after menu actions with Undo ("Got it. We'll show fewer dishes like this.", "Noted: too spicy…", "Saved to Curious.") | [L](reference/light/today-eating-toast.png) | Keep | Toast with Undo (C-components). | PRD rule 4: every signal undoable. |

## 7. Recipe (currently the back of the Today card)

| # | Item | Shot | Decision | iOS-native replacement | Reason |
|---|---|---|---|---|---|
| R1 | Flip to the back of the card; "↶ Card" back button and "📖 Recipe" tag | [L](reference/light/today-recipe.png) | Simplify | Pushed Recipe screen with the dish name as navigation title and the system back button. | Native navigation; long content needs a full screen. |
| R2 | Facts: total time, hands-on time, difficulty; servings stepper (− 2 +) | [L](reference/light/today-recipe.png) · [D](reference/dark/today-recipe.png) | Simplify | Facts as a footnote row; servings as a UIStepper-style control. | Native controls. |
| R3 | Rule tweaks ("🌶️ Toned to Medium · 1 chili instead of 3") | [L](reference/light/today-recipe.png) | Keep | Inset list rows with a symbol. | Shows how the recipe respects the user's rules (PRD rule 2). |
| R4 | "Change anything…" free-text field + quick chips (Original way, Quicker, Vegetarian, Less oil, Air fryer, For 4 people) + applied changes as removable chips | [L](reference/light/today-recipe.png) | Keep | Text field with send button; capsule buttons below. | Existing AI recipe feature (PRD feature 08). |
| R5 | Ingredients grouped (The base / The star / To finish), metric + US quantities, tap to check off, flagged ingredients in red | [L](reference/light/today-recipe-full.png) | Simplify | Inset grouped list sections with checkmark rows; flagged rows with warning symbol + text. | Native checklist. |
| R6 | Steps with number badge, minutes, sensory cue, tap to mark done | [L](reference/light/today-recipe-full.png) | Simplify | Numbered list rows; done = checkmark and secondary text colour. | |
| R7 | Tip and "Serve with" boxes; "⚠️ Check labels for allergens" | [L](reference/light/today-recipe-full.png) | Keep | Footnote rows / callout. | Safety and usefulness. |
| R8 | Eat this + Share + back buttons at the bottom of the recipe | [L](reference/light/today-recipe-full.png) | Simplify | Eat this as a bottom toolbar button; Share as a navigation bar button. | Standard placement. |
| R9 | Loading skeleton + "Writing your recipe…" centred loader | [L](reference/light/today-recipe-loading.png) | Simplify | Redacted placeholder rows; inline progress text, no centred popup. | |
| R10 | "Recipes aren't available here" + "Search the web" / "Couldn't write this recipe" + Try again | [L](reference/light/today-recipe-unavailable.png) | Keep | ContentUnavailableView with the same actions. | PRD: AI failures must not break the screen. |
| R11 | Flip-out / flip-in animation (170 ms + 240 ms) | [L](reference/light/today-recipe-loading.png) | Remove | System push transition. | Replaced by R1. |

## 8. Swipe

| # | Item | Shot | Decision | iOS-native replacement | Reason |
|---|---|---|---|---|---|
| S1 | Header "Swipe" + Undo icon button (disabled when nothing to undo) | [L](reference/light/swipe-start.png) · [L](reference/light/swipe-mid-batch.png) | Simplify | Navigation bar title + trailing "Undo" bar button (arrow.uturn.backward). | N3. |
| S2 | Batch progress: 10 circular slots; done slots show the dish emoji coloured by action; current slot dashed and enlarged | [L](reference/light/swipe-mid-batch.png) | Simplify | Segmented progress bar with 10 segments in tint (or page-dot style) plus a visible caption "4 of 10 · Your picks refresh at 10" (design.md 8.4; the prototype only has it for screen readers). | Clear progress toward the refresh; less decoration. |
| S3 | Card deck: top card + 2 behind (offset, scaled, rotated ±2°) | [L](reference/light/swipe-start.png) | Simplify | Keep the peek of the next card (offset + scale), no rotation. | Reads as a deck without the tilt. |
| S4 | Swipe card content: origin, emoji, name, description (3 lines), ingredients line, compact flavour block, texture and diet chips | [L](reference/light/swipe-start.png) · [D](reference/dark/swipe-mid-batch.png) | Simplify | Same order as the Today card (section 6 rules), photo/emoji tile larger; trims on short screens as the prototype does. | One card language for both tabs. |
| S5 | Drag gestures: right = Want to try / Like, left = Nope, up = Curious; card follows the finger, rotates up to ±12°, flies off (250 ms); springs back under the threshold; thresholds 35 % width / 25 % height / 800 pt/s | [L](reference/light/swipe-dragging.png) | Keep | Same gesture model; Reduce Motion = no rotation, fade out / fade in (as coded). | Core interaction; motion here is information, not decoration. |
| S6 | Stamp labels during drag (NOPE / Curious? / LIKE), fading in with drag distance | [L](reference/light/swipe-dragging.png) · [D](reference/dark/swipe-dragging.png) | Simplify | Keep the fade-in label in the action colour, upright, system font, no border. | Shows the result before release (design.md 8.2). |
| S7 | Three action buttons: 62 pt circles (Nope red ×, Curious blue ? 52 pt, Like green ♥) with labels, hard shadows | [L](reference/light/swipe-start.png) | Simplify | Three circular buttons with symbols, action colour fill, label below, no border or hard shadow; 44 pt minimum target. Label right action per D1. | Gesture alternative (accessibility); native styling. |
| S8 | Tap card → detail sheet: bigger card, "What goes in", the 3 action buttons, "🍴 I'm eating this now" | [L](reference/light/swipe-detail-sheet.png) | Simplify | Standard sheet with medium and large detents and grabber; Eat this as a text button. | Standard sheet. |
| S9 | Keyboard: ← Nope, → Like, ↑ Curious, Enter opens detail, Backspace / ⌘Z undo | n/a | Keep | Same on the web build. | Cheap accessibility win for desktop. |
| S10 | Undo within the batch; batch resumes after leaving; nothing applied until card 10 | [L](reference/light/swipe-mid-batch.png) | Keep | Same. | design.md 8.4. |
| S11 | "Getting to know these dishes…" centred loader while AI enriches the batch | [L](reference/light/swipe-enriching-busy.png) | Simplify | Non-blocking; cards show catalog text at once and update in place. | The loader covers the card the user is about to judge. |
| S12 | Out of cards: "You've seen everything for now. New dishes arrive tomorrow." + Back to Today | [L](reference/light/swipe-out-of-cards.png) | Simplify | ContentUnavailableView with the same copy and button. | Native empty state. |
| S13 | First-visit coach overlay showing the three directions (design.md 8.6; CSS exists, never rendered) | not rendered | Simplify | One-time tip (TipKit-style popover or inline hint above the buttons), dismissed by the first swipe. | Needed for first use; lighter than a full overlay. |

## 9. My Taste

| # | Item | Shot | Decision | iOS-native replacement | Reason |
|---|---|---|---|---|---|
| M1 | Header "My Taste" + gear button → Settings | [L](reference/light/mytaste.png) | Simplify | Large title + trailing Settings bar button. | N3. |
| M2 | Identity card: purple card with atlas line texture, tilted Mango level sticker ("Level 4 · Wanderer"), name 40 px, 2–3 multi-colour tilted identity tags, "9 dishes · 7 countries", home, level progress bar + "4 more countries to Navigator" | [L](reference/light/mytaste.png) · [L](reference/light/mytaste-new-user.png) · [D](reference/dark/mytaste.png) | Simplify | Header card in the tint colour (adapts to dark mode), no texture or tilt: level as a capsule, name in Title 1, tags as capsules, stats as subheadline, a standard progress view with the caption. | Keeps every piece of information; drops decoration. Fixes hard-coded light colours in dark mode. |
| M3 | Tap identity card to share (prototype shares text; design.md asks for a 9:16 image) | [L](reference/light/mytaste.png) | Keep | System share sheet; image card can come later. | Existing feature. |
| M4 | Tolerance bands "Your comfort zone": 6 tracks (Heat, Sour, Sweet, Umami, Richness, Funk), band = comfort range, dot = sweet spot, dashed + "Still learning", "Changed" caption; read-only | [L](reference/light/mytaste-tolerance-bands-unmounted.png) (mounted by the capture script) | Keep | Inset grouped list, one row per dimension: name, track (system fill colours, tint marker), end labels; spoken description per row. Band change animates once (600 ms). | Owner keeps the bands. They are in design.md 9.3 and coded in the prototype (`trackHTML`) but **not shown** on the page. |
| M5 | "Show all flavors" for the other 11 dimensions | not in prototype | Keep | Disclosure row → pushed list with all 17. | design.md 9.3. |
| M6 | "What do these mean?" help sheet | [L](reference/light/mytaste-explain-sheet.png) | Simplify | Standard medium-detent sheet with the same copy and a "Got it" button. Add the link under the bands (no button exists in the prototype). | |
| M7 | "My rules" section inline on My Taste: Heat (5), Numbing (3), Allergies (9), Diet (3), Skip ingredients | [L](reference/light/mytaste.png) · [L](reference/light/mytaste-full.png) | Simplify | One summary row on My Taste ("My rules · Medium heat · No peanuts") that pushes a My rules screen using the same controls as onboarding (O6, O7), including No pork. | Same function, shorter page; one editor for rules. |
| M8 | Ledger: accordions Loved, Liked, Curious, Not for me with counts; rows with image tile, name, region, date/source | [L](reference/light/mytaste-ledger-open.png) · [L](reference/light/mytaste-ledger-open-full.png) | Simplify | Inset grouped section with one navigation row per list (title, trailing count) that pushes the list screen. List names per D2. | Native lists instead of accordions; scales past 10 items without "See all". |
| M9 | Loved row actions "Cook · Find · Remove" | [L](reference/light/mytaste-ledger-open.png) | Simplify | Row tap opens the dish; "Cook" (recipe) stays; Remove via swipe action and Edit mode. "Find" removed (C17). | Restaurant layer removed; native row actions. |
| M10 | Not for me row: always-visible **Undo**; toast "Moved back… Your picks update on the next refresh." with Undo | [L](reference/light/mytaste-undo-toast.png) | Keep | Trailing "Undo" text button on each row (not hidden behind a swipe), toast with Undo. | PRD rule 4; design.md 9.4. |
| M11 | "See all" when a list has over 10 items | n/a | Remove | Not needed once lists are pushed screens (M8). | Dead once M8 is built. |

## 10. Picks Refreshed moment (options for the owner)

What the prototype does today ([calculating](reference/light/picks-refreshed-calculating.png), [sheet](reference/light/picks-refreshed-sheet.png)): after the 10th swipe a purple full-screen overlay runs for 3.4 s (orbiting dish emoji, spinning progress ring, two pulsing rings, wobbling chopsticks, narrated sentences, six jittering flavour bars that settle on the new values, a counter "1,862 dishes fit you now", skippable), then a Mango full-screen sheet pops in: ✨, "Picks refreshed", 1–2 change lines ("Sour: we'll go easier on it."), **See new picks** / **Keep swiping**. The My Taste tab gets a dot; bands show "Changed" next visit. design.md 8.5 specified a shorter version (dots merge → Mango fill → sheet, ~1.2 s, optional band preview).

The owner wants this moment **clear and intuitive** and also **fewer custom animations**. Three options:

| | A. Native sheet + one band animation (recommended) | B. Short progress step, then sheet | C. Inline result, no modal |
|---|---|---|---|
| What the user sees | The 10th progress segment fills; a standard large sheet slides up: "Picks refreshed", 1–2 change lines, **one** tolerance band animating from old to new (the most-changed dimension), buttons See new picks / Keep swiping. | A ≤ 1.2 s screen: system spinner, "Updating your picks…", the six flavour bars move once from old to new values; then the same sheet as A. Skippable by tap. | The progress bar completes; a result card replaces the progress area at the top of Swipe: "Picks refreshed · Sour: we'll go easier on it", button See new picks; Today tab gets a badge. Next batch loads below. |
| Custom animations | 1 (band slide, 600 ms). Sheet motion is the system's. | 2 (bars settle, spinner is system). | 0 (system insert/fade only). |
| Clarity | High: a modal moment that names the change and shows it on the band the user will meet again in My Taste. | Highest sense of "work done for me" (labour illusion); change shown twice. | Medium: easy to miss mid-flow, weakest "moment". |
| Cost per batch for the user | ~0 s wait. | +~1 s every 10 cards. | 0 s; no interruption. |
| Build effort | Low (sheet + one transition). | Medium (timed screen, skip, reduced-motion variant). | Low. |
| Reduce Motion | Band jumps to new position; sheet uses system reduced motion. | Bars jump; screen shows ≤ 0.5 s or is skipped. | Unchanged. |
| SwiftUI later | `.sheet` + `withAnimation` on one view. | `ProgressView` + `withAnimation`; timer. | Inline view + `.badge`. |
| Onboarding "Building your taste" (O9) | No overlay: go straight to the reveal page. | Same short progress screen, with the onboarding sentences. | No overlay. |

Recommendation: **A**. It keeps a distinct, readable moment, ties the message to the tolerance band (which teaches what the bands mean), and uses one meaningful animation instead of about ten decorative ones. B is the fallback if testing shows the refresh feels "too instant to trust". C fails the "clear" requirement for most users.

## 11. Restaurant layer removals (deferred, not built in v1)

| # | Item | Where | Decision | Replacement | Reason |
|---|---|---|---|---|---|
| X1 | "Find a spot" round pin button on Eat out cards (Google Maps "near me" search) | [L](reference/light/today-eat-out-card.png) | Remove | none | decisions.md 2026-12-17: restaurant layer deferred. |
| X2 | "Find" link on Loved ledger rows | [L](reference/light/mytaste-ledger-open.png) | Remove | none | Same. |
| X3 | Distance, open status and price band in the Eat out meta row (design.md 7.4) | not in prototype | Remove | Meta row keeps dish-level info only (C9). | Same. |
| X4 | Eat out hunger filters "under $10", "$10–20", "within 15 min travel", "short wait" (design.md 7.2) | not in prototype | Remove | Hunger levels for Eat out filter by dish type and portion only. | Same. |
| X5 | Swap chips "Cheaper" and "Closer" (design.md 7.6) | not in prototype | Remove | none | Same. |
| X6 | Today states "Turn on location…" and "Most spots near you are closed now" (T13); location permission prompt on first Eat out (design.md 13) | not in prototype | Remove | none | Same. |

## 12. Motion inventory

Every animation found in the prototype CSS and code, with its fate. Durations are the prototype's.

| # | Motion | Where | Decision | Replacement | Reason |
|---|---|---|---|---|---|
| A1 | Cover emoji float (5.5 s loop), badge pop, staggered title/slogan/button pop-in with overshoot | [L](reference/light/cover.png) | Remove | Static welcome. | Decorative. |
| A2 | Picks stack "popin" (450 ms, overshoot) after Show/Refresh picks | [L](reference/light/today-cook.png) | Simplify | 200 ms fade (design.md 12). | Feedback that picks changed; no bounce. |
| A3 | "fadein" when AI text replaces template text (250 ms) | today cards | Keep | 200 ms cross-fade. | Signals a content change. |
| A4 | Skeleton pulse (1.1 s loop) | [L](reference/light/today-loading.png) | Keep | System-like shimmer; static under Reduce Motion (as coded). | Loading feedback. |
| A5 | Swap Y-axis flip (350 ms) | today card | Simplify | Cross-fade (C21). | Owner: fewer custom animations. |
| A6 | Recipe flip-out / flip-in (170 + 240 ms) | today card | Remove | Push transition (R1, R11). | |
| A7 | Hunger tile tilt and press scale; chip press scale (.96); hard-shadow button press offset | today, chips, buttons | Remove | System control highlight states. | Decorative. |
| A8 | Tab background transition (200 ms) | tab bar | Remove | System tab bar. | |
| A9 | Swipe drag follow + rotation (±12°), fly-off (250 ms), spring back (300 ms) | [L](reference/light/swipe-dragging.png) | Keep | Same; Reduce Motion = fade. | Core gesture feedback. |
| A10 | Stamp label fade-in during drag | [L](reference/light/swipe-dragging.png) | Keep | Same (S6). | Information before commit. |
| A11 | Next card moves up from the deck | swipe | Keep | Same, no rotation. | Continuity of the deck. |
| A12 | Batch slot fill transition (200 ms) and current-slot scale (1.12) | [L](reference/light/swipe-mid-batch.png) | Simplify | Progress segment fill (150 ms), no scale. | |
| A13 | "Calculating" overlay: orbit spin (6 s loop), orbs fly in/out (700 ms), core wobble loop, 2 pulse rings, progress ring, narrated step text pop, bars jitter (150 ms) then settle with overshoot, number counter, collapse (3.4 s Swipe / 4.6 s onboarding) | [L](reference/light/picks-refreshed-calculating.png) · [L](reference/light/onboarding-building-taste.png) | Remove | Option A/B/C in section 10. | Mostly decorative; owner asked for fewer custom animations. |
| A14 | Reveal / Picks refreshed sheet pop-ins (staggered 120 ms, overshoot) | [L](reference/light/picks-refreshed-sheet.png) · [L](reference/light/onboarding-reveal.png) | Remove | System sheet presentation. | Decorative. |
| A15 | Tolerance band and marker slide old → new (600 ms, once) | [L](reference/light/mytaste-tolerance-bands-unmounted.png) | Keep | Same; jump under Reduce Motion. | The one animation that explains learning (Option A uses it). |
| A16 | Passport stamp drop (700 ms spring) + haptic | passport | Simplify | Haptic + toast "Stamped!"; new stamp appears with a 200 ms fade. | Celebration kept as feedback, not as a custom spring. |
| A17 | Sheet rise (custom keyframes) + backdrop fade | all sheets | Simplify | System sheet transition and dimming. | Standard sheets. |
| A18 | Toast slide-in | toasts | Keep | Short slide/fade from the bottom (200 ms). | Needed for Undo visibility. |
| A19 | Accordion chevron rotation (200 ms) | ledger | Remove | Pushed lists (M8) use the system disclosure chevron. | |
| A20 | Busy loader: pop-in scale, steam puffs, emoji wobble, bouncing dots | [L](reference/light/today-reasons-busy.png) | Remove | Inline system spinner (T11, R9, S11). | Decorative; covers content. |
| A21 | Favourite lookup emoji wobble (`.spin`) | [L](reference/light/onboarding-2-favs-lookup.png) | Simplify | System spinner in the row. | |
| A22 | Carousel dots width transition (`.cdots`) | dead code since v4 | Remove | none | Unused. |
| A23 | Haptics: 10 ms on swipe, 30 ms on Eat this / reveal, 25 ms at end of calculating | n/a | Keep | Light impact on swipe commit, success notification on Eat this. Web: `navigator.vibrate` where supported. | Native feel, no visual cost. |

## 13. Prototype vs design.md: differences that need an owner decision

These are not style questions; the two sources disagree on behaviour or naming. The audit marks the related rows Keep/Simplify, and DESIGN.md will follow the owner's answer.

| # | Topic | Prototype | design.md v2.1 / PRD / owner brief | Suggested answer |
|---|---|---|---|---|
| D1 | Right-swipe action name | **Like** (heart) | **Want to try** (design.md 8, PRD feature 03, owner brief) | Use **Want to try**; it says what happens (the dish goes on a list). |
| D2 | Ledger lists | Loved · **Liked** · **Curious** · Not for me; Curious swipes and "Save for later" go to "Curious" | Loved · **Want to try** · Not for me; Curious is not a list (design.md 8.3, 9.4) | Three lists: Loved, Want to try (right swipes + Save for later), Not for me. Curious stays a hidden signal. |
| D3 | Passport outline stamps | Outline stamps for Curious dishes | Outline stamps for Want to try (design.md 8.3) | Follow D2. |
| D4 | Heat levels | 5 (Not spicy, Mild, Medium, Hot, Extra hot) + a Numbing choice | 4 (Mild, Medium, Hot, Bring it), no numbing | Keep the prototype's 5 + numbing (more precise, already coded). |
| D5 | Dietary rules | 12: 9 allergens + Vegetarian, Vegan, Halal | PRD / decisions: 13 incl. **No pork** | Add No pork. |
| D6 | Place names | Country table uses e.g. "Taiwan", "Hong Kong" | decisions.md: Olympic (IOC) naming, e.g. "Chinese Taipei", "Hong Kong, China" | Apply the IOC list everywhere a place is named (origin line, Passport, home picker). |
| D7 | Recipe | AI recipe on the back of the card, adjustable | "See recipe" text link (design.md 7.4) | Keep the AI recipe, as a pushed screen (R1). |
| D8 | Today first screen | Hunger tiles with emoji, no helper line | Segmented control + helper line | Segmented control + helper line (T1, T2). |
| D9 | My Taste content | My rules inline; no bands | Bands, ledger, passport; rules not on this page | Bands + rules summary row + ledger + passport (M4, M7). |
| D10 | Cover, "Building your taste", reveal | Present | Not in design.md 13 | Keep cover and reveal simplified (O1, O10); overlay per section 10. |

## 14. Prototype defects found while capturing

| # | Defect | Evidence | Effect on the rebuild |
|---|---|---|---|
| B1 | Narration text in the calculating overlay wraps one word per line: the overlay's `.step` class collides with the recipe `.step` grid (`grid-template-columns: 30px 1fr auto`). | [L](reference/light/picks-refreshed-calculating.png) | Moot if A13 is removed; avoid generic class names. |
| B2 | Hunger helper line (`.helper`) is styled but never rendered. | [L](reference/light/today-cook.png) | Build it (T2). |
| B3 | Swipe "4 of 10 · Your picks refresh at 10" exists only as screen-reader text. | [L](reference/light/swipe-mid-batch.png) | Show it (S2). |
| B4 | First-visit coach overlay: CSS and removal code exist, nothing renders it. | n/a | Build the simpler tip (S13). |
| B5 | Tolerance bands: `trackHTML()` and CSS exist, `renderTaste()` does not mount them; the "What do these mean?" sheet has no button that opens it. | [L](reference/light/mytaste-tolerance-bands-unmounted.png) · [L](reference/light/mytaste-explain-sheet.png) | Build both (M4, M6). Screenshots were made by mounting the prototype's own code. |
| B6 | Dark mode: identity card, calculating overlay, reveal and Picks refreshed sheet use hard-coded light colours (`#5B3A8C`, `#FFB627`, `#FFFDF9`). | [D](reference/dark/mytaste.png) · [D](reference/dark/picks-refreshed-sheet.png) | Use semantic colours only. |
| B7 | Empty Today state points to "My Taste settings", but rules live in "My rules". | [L](reference/light/today-no-picks.png) | Fix copy (T9). |

## 15. Shared components (cross-reference)

| # | Component | Shot | Decision | iOS-native replacement | Reason |
|---|---|---|---|---|---|
| K1 | Primary button: pill 52 px, brand fill, 2 px border, hard shadow, 17 px 700 | [L](reference/light/today-card.png) | Simplify | Prominent (filled) button, 50 pt, radius 12 or capsule, Headline weight. | G5. |
| K2 | Secondary button: white pill with border + hard shadow | [L](reference/light/feedback-sheet.png) | Simplify | Bordered (tinted) button. | |
| K3 | Ghost / link button (brand text, 44 px) | [L](reference/light/onboarding-1-home-empty.png) | Keep | Plain text button in tint. | Already native-like. |
| K4 | Toast: dark capsule above the tab bar, 5 s, Undo in Mango | [L](reference/light/today-eating-toast.png) · [D](reference/dark/today-eating-toast.png) | Simplify | Material capsule banner above the tab bar, Undo in tint, 4–5 s, announced to screen readers. iOS has no system toast; keep it minimal. | Undo must be reachable (PRD rule 4). |
| K5 | Bottom sheet: custom, 28 px top radius, grabber, backdrop, max 88 % height | [L](reference/light/mytaste-settings.png) | Simplify | Standard sheet with medium / large detents, grabber, system dimming. | Owner direction. |
| K6 | Full-screen sheet (reveal, Picks refreshed) | [L](reference/light/picks-refreshed-sheet.png) | Simplify | Large sheet or full-screen cover on system background (section 10). | |
| K7 | Chips (38 px, 2 px border; selected = Mango fill) | [L](reference/light/onboarding-3-nogos.png) | Simplify | Capsule toggle buttons (32 pt, tinted when on) only where a list is not better; selection lists use checkmark rows. | |
| K8 | Text fields (50 px, 2 px border, focus = brand border) | [L](reference/light/onboarding-1-home-selected.png) | Simplify | iOS-style fields inside grouped rows; search uses a search field. | |
| K9 | Centred busy loader | [L](reference/light/today-reasons-busy.png) | Remove | Inline spinners (A20). | |
| K10 | Feedback sheet "How was the …?": Loved it / It was fine / Not for me, then optional reason chips (Too spicy, Too mild, Too heavy, Too sour, Not my thing) + Done; shown on next open ≥ 1 h after Eat this, never twice | [L](reference/light/feedback-sheet.png) · [L](reference/light/feedback-not-for-me-reasons.png) | Simplify | Standard medium-detent sheet; three full-width buttons; reason chips as capsule toggles; Done. | Keep the learning loop (PRD feature 04); native sheet. |
| K11 | Settings sheet (Name + Save, "Start over") | [L](reference/light/mytaste-settings.png) | Simplify | Pushed Settings screen, grouped list (Name, later Account and Delete account from PRD feature 09). | Settings is content, not a quick task. |
| K12 | "Start over?" confirm sheet (red button) | [L](reference/light/mytaste-start-over-confirm.png) | Simplify | Native confirmation dialog with a destructive button. | |
| K13 | Passport grid: 4 columns, circular stamps with Mango ring, flag + short name, ×n badge, outline stamps, faint empty slots, "See all" | [L](reference/light/mytaste-passport.png) · [D](reference/dark/mytaste-passport.png) | Simplify | Grid of circular stamps (Mango ring kept, no tilt or hard shadow), count badge, one row of empty slots; "See all" pushes the full Passport. | Keeps the collection feel with native styling. |
| K14 | Full Passport grouped by country with counts, Curious section | [L](reference/light/mytaste-passport-all.png) | Simplify | Pushed screen, sections per place (IOC names, D6), Want to try section per D3. | |
| K15 | "Stamped! … added to your Passport." / "First stamp from …" toast with Undo | [L](reference/light/today-eating-toast.png) | Keep | Toast (K4). | Confirms the only logging action. |

## 16. Tally

| Decision | Count |
|---|---|
| Keep | 46 |
| Simplify | 77 |
| Remove | 23 |
| **Total rows** | **146** |

Counted over the decision columns of sections 2–9, 11, 12 and 15 ("Keep (owner check)" counts as Keep). Sections 10, 13 and 14 are options, questions and defects, not counted. Two restaurant removals appear twice on purpose (C17 = X1, T13 = X6), so that section 11 is complete on its own. No row removes a feature from the owner's keep list: every Remove is decoration, restaurant layer, dead code or a custom animation replaced by a system one.

## 17. Capture notes

- Screens were captured by [`capture_prototype.mjs`](capture_prototype.mjs) in headless Chromium at 390 × 844, device scale 2, for `prefers-color-scheme: light` and `dark`. Long screens also have a `-full.png` full-page image.
- The clock is fixed (Fri 18 Dec 2026, 18:30) and `Math.random` is seeded so picks and batches are repeatable. The demo user is "Maya", home Philippines, favourites Adobo, Sinigang, Phở bò, no peanuts, medium heat.
- `window.claude` (the artifact runtime) is stubbed: no database sync; AI reasons return nothing (template reasons show); recipes are a generic placeholder built from the dish's catalog ingredients; dish lookup returns "not found". Native-script names therefore do not appear in the screenshots.
- `mytaste-tolerance-bands-unmounted` and `mytaste-explain-sheet` were produced by mounting the prototype's own unused code (B5). The swipe coach overlay (B4) and the design.md-only states (Today error, location states) have no screenshot.
- Tokens: [`prototype-tokens.json`](prototype-tokens.json) holds the computed custom properties and per-component computed styles for both themes, plus a summary of distinct sizes, radii, paddings and shadows. No theme attribute is set at load; the light values are the default.
