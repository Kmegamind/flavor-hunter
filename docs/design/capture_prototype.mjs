#!/usr/bin/env node
// Capture reference screenshots of every Flavor Hunter prototype screen and state
// (390x844, light and dark) into docs/design/reference/{light,dark}/<area>-<state>.png.
//
// The prototype is a single 1.1 MB HTML file (it embeds the dish catalog). Do not read it as
// text: serve it and drive it here.
//
// Run from a scratch folder that has @playwright/test installed (never install into the repo):
//   cd <scratch>/proto && python3 -m http.server 3217 --bind 127.0.0.1      # folder holds index.html = the prototype
//   cd <scratch>/tool  && npm i @playwright/test
//   PROTO_URL=http://127.0.0.1:3217/index.html OUT=<repo>/docs/design/reference \
//     [PW_CHROME=<path to a cached chromium>] [ONLY=today-cook,swipe-start] [THEMES=light,dark] \
//     node <repo>/docs/design/capture_prototype.mjs
//
// Determinism: Math.random is seeded, the clock is fixed to Fri 18 Dec 2026 18:30 local, and
// window.claude (the artifact runtime the prototype was built for) is stubbed:
//   - use('db') / use('user') return null, so state lives only in localStorage;
//   - use('sample').json() returns an empty reasons list (template "Why this" text stays) and a
//     generic recipe built from the dish's own catalog ingredients. AI text in the screenshots is
//     therefore placeholder content: compare layout, not wording.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
const require = createRequire(path.join(process.cwd(), 'package.json'));
const { chromium } = require('@playwright/test');

const URL = process.env.PROTO_URL || 'http://127.0.0.1:3217/index.html';
const OUT = process.env.OUT || 'docs/design/reference';
const ONLY = process.env.ONLY ? new Set(process.env.ONLY.split(',')) : null;
const THEMES = (process.env.THEMES || 'light,dark').split(',');
const VIEWPORT = { width: 390, height: 844 };
const FIXED_TIME = new Date('2026-12-18T18:30:00');
const LS_KEY = 'flavorhunter.v2.state';

// ---------- page-side stubs (run before any prototype script) ----------
function initStubs({ state, recipeDelay, noClaude }) {
  let seed = 7;
  Math.random = () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  try { navigator.share = undefined; } catch (e) { }
  if (state) localStorage.setItem('flavorhunter.v2.state', state);
  if (noClaude) return;
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const sample = {
    async json(prompt) {
      if (prompt.includes('home-cook recipe')) {
        await wait(recipeDelay);
        const m = prompt.match(/Ingredients our catalog lists for it: (.*)/);
        const items = (m ? m[1] : 'onion, garlic, oil').split(', ').map(s => s.replace(/ \(optional\)/, '')).slice(0, 8);
        return { servings: 2, total_min: 40, active_min: 15, difficulty: 'Easy', tweaks: [{ icon: '🌶️', label: 'Toned to Medium', detail: 'placeholder tweak' }],
          ingredients: items.map((it, i) => ({ group: i < 3 ? 'base' : i < 6 ? 'star' : 'finish', item: it, qty: i + 1, unit: i % 2 ? 'tbsp' : 'g', note: '', optional: false, swap: '' })),
          steps: ['Prepare and measure everything.', 'Build the base over medium heat until fragrant.', 'Add the main ingredients and simmer.', 'Season, taste and adjust.', 'Finish and serve hot.'].map((t, i) => ({ text: t, min: 3 + i * 4, cue: 'placeholder cue' })),
          tip: 'Placeholder tip (stubbed AI output).', serve_with: 'steamed rice' };
      }
      await wait(900);
      if (prompt.includes('"Why this" line')) return { reasons: [] };
      return { status: 'unknown' };
    }
  };
  window.claude = { use: async name => (name === 'sample' ? sample : null) };
}

// ---------- helpers ----------
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function fonts(page) { await page.evaluate(() => document.fonts.ready); await sleep(150); }
async function clickA(page, a, v) { await page.locator(v ? `[data-a="${a}"][data-v="${v}"]` : `[data-a="${a}"]`).first().click(); await sleep(250); }
// Opening Swipe starts an AI enrichment call with a centred "busy" loader; wait for it to clear.
async function toSwipe(page) { await clickA(page, 'tab', 'swipe'); await sleep(1400); }
async function typeIn(page, sel, text) { const el = page.locator(sel); await el.click(); await el.pressSequentially(text, { delay: 20 }); await sleep(250); }

// Drive the real onboarding once to obtain an onboarded state (homes, favourites, rules, picks).
async function onboard(page) {
  await clickA(page, 'cover-start');
  await page.locator('#ob-name').fill('Maya');
  await typeIn(page, '#ob-q', 'Philip');
  await clickA(page, 'ob-home', 'PH');
  await clickA(page, 'ob-next');
  for (const q of ['Adobo', 'Sinigang', 'Pho']) { await typeIn(page, '#ob-dish', q); await page.locator('[data-a="fav-pick"]').first().click(); await sleep(250); }
  await clickA(page, 'ob-next');
  await clickA(page, 'ob-diet', 'peanut');
  await clickA(page, 'ob-next');
  await clickA(page, 'ob-heat', 'medium');
}

// Seed a lived-in history (stamps, loved, liked, curious, not-for-me) for My Taste screens.
const LIVED_IN = `(() => {
  const pick = (iso, n) => DISHES.filter(d => d.country === iso && d.role === 'm').slice(0, n).map(d => d.id);
  const ids = [...pick('PH', 2), ...pick('JP', 2), ...pick('MX', 1), ...pick('TH', 1), ...pick('IN', 1), ...pick('ET', 1), ...pick('IT', 1)];
  const now = Date.now(), day = 864e5;
  ids.forEach((id, i) => { S.stamps[id] = { n: i === 0 ? 3 : 1, first: now - (20 - i) * day, last: now - (10 - i) * day, rot: (i % 5) * 3 - 6 }; S.events.push({ t: 'eat', id, at: now - (10 - i) * day }); });
  S.loved = ids.slice(0, 3).map((id, i) => ({ id, at: now - i * day }));
  S.liked = pick('KR', 2).map(id => ({ id, at: now }));
  S.want = [...pick('PE', 1), ...pick('GE', 1), ...pick('VN', 1)].map(id => ({ id, at: now, src: 'Swipe' }));
  S.nope = pick('GB', 2).map(id => ({ id, at: now }));
  S.nope.forEach(n => S.events.push({ t: 'nope', id: n.id, at: now }));
  applyLearning(); save(); render();
})()`;

// ---------- scenarios ----------
// state: null = fresh, 'onboarded' = after onboarding, 'lived' = onboarded + history
// run(page) brings the page into the state to capture. full: also save a full-page image.
const S_ = (name, state, run, opts = {}) => ({ name, state, run, ...opts });
const scenarios = [
  // Cover + onboarding
  S_('cover', null, async () => {}),
  S_('onboarding-1-home-empty', null, async p => { await clickA(p, 'cover-start'); }),
  S_('onboarding-1-home-selected', null, async p => { await clickA(p, 'cover-start'); await p.locator('#ob-name').fill('Maya'); await typeIn(p, '#ob-q', 'Philip'); await clickA(p, 'ob-home', 'PH'); }),
  S_('onboarding-2-favs-search', null, async p => {
    await clickA(p, 'cover-start'); await typeIn(p, '#ob-q', 'Philip'); await clickA(p, 'ob-home', 'PH'); await clickA(p, 'ob-next');
    await typeIn(p, '#ob-dish', 'Adobo'); await p.locator('[data-a="fav-pick"]').first().click(); await sleep(250);
    await typeIn(p, '#ob-dish', 'Sinig'); }),
  S_('onboarding-2-favs-lookup', null, async p => {
    await clickA(p, 'cover-start'); await typeIn(p, '#ob-q', 'Philip'); await clickA(p, 'ob-home', 'PH'); await clickA(p, 'ob-next');
    await typeIn(p, '#ob-dish', 'Grandma soup'); await p.locator('[data-a="fav-find"]').click(); await sleep(450); }),
  S_('onboarding-2-favs-done', null, async p => {
    await clickA(p, 'cover-start'); await typeIn(p, '#ob-q', 'Philip'); await clickA(p, 'ob-home', 'PH'); await clickA(p, 'ob-next');
    for (const q of ['Adobo', 'Sinigang', 'Pho']) { await typeIn(p, '#ob-dish', q); await p.locator('[data-a="fav-pick"]').first().click(); await sleep(250); } }),
  S_('onboarding-3-nogos', null, async p => { await onboard(p); await clickA(p, 'ob-back'); await typeIn(p, '#ob-skip', 'cilantro'); }),
  S_('onboarding-4-heat', null, async p => { await onboard(p); }),
  S_('onboarding-building-taste', null, async p => { await onboard(p); await clickA(p, 'ob-finish'); await sleep(2300); }),
  S_('onboarding-reveal', null, async p => { await onboard(p); await clickA(p, 'ob-finish'); await sleep(5600); }),

  // Today
  S_('today-first-open', 'onboarded', async p => { await p.evaluate('S.today = null; render()'); }),
  S_('today-loading', 'onboarded', async p => { await p.locator('[data-a="picks"]').click(); await sleep(120); }),
  S_('today-hunger-peckish', 'onboarded', async p => { await clickA(p, 'hunger', 'p'); }),
  S_('today-cook', 'onboarded', async p => { await clickA(p, 'mode', 'cook'); }, { full: true }),
  S_('today-eat-out', 'onboarded', async p => { await clickA(p, 'mode', 'eat'); }, { full: true }),
  S_('today-card', 'onboarded', async p => { await clickA(p, 'mode', 'cook'); await p.evaluate('document.querySelector("article[data-slot]").scrollIntoView({block:"start"}); scrollBy(0,-8)'); await sleep(200); }),
  S_('today-card-menu', 'onboarded', async p => { await clickA(p, 'mode', 'cook'); await p.locator('[data-a="menu"]').first().click(); await sleep(200); await p.evaluate('document.querySelector(".menu").scrollIntoView({block:"center"})'); await sleep(200); }),
  S_('today-eat-out-card', 'onboarded', async p => { await clickA(p, 'mode', 'eat'); await p.evaluate('document.querySelector("article[data-slot] .cardacts").scrollIntoView({block:"center"})'); await sleep(200); }),
  S_('today-swapped', 'onboarded', async p => { await clickA(p, 'mode', 'cook'); await p.locator('[data-a="swap"]').first().click(); await sleep(1300); await p.evaluate('document.querySelector("article[data-slot]").scrollIntoView({block:"start"})'); await sleep(200); }),
  S_('today-recipe-loading', 'onboarded', async p => { await clickA(p, 'mode', 'cook'); await p.locator('[data-a="flip"]').first().click(); await sleep(900); }, { recipeDelay: 60000 }),
  S_('today-recipe', 'onboarded', async p => { await clickA(p, 'mode', 'cook'); await p.locator('[data-a="flip"]').first().click(); await sleep(1500); await p.evaluate('document.querySelector("article[data-slot]").scrollIntoView({block:"start"})'); await sleep(200); }, { full: true }),
  S_('today-recipe-unavailable', 'onboarded', async p => { await clickA(p, 'mode', 'cook'); await p.locator('[data-a="flip"]').first().click(); await sleep(800); await p.evaluate('document.querySelector("article[data-slot]").scrollIntoView({block:"start"})'); await sleep(200); }, { noClaude: true }),
  S_('today-eating-toast', 'onboarded', async p => { await clickA(p, 'mode', 'cook'); await p.evaluate('document.querySelector("article[data-slot]").scrollIntoView({block:"start"})'); await p.locator('[data-a="eat"]').first().click(); await sleep(350); }),
  S_('today-no-picks', 'onboarded', async p => { await p.evaluate('S.today = { hunger: "h", cook: [], eat: [] }; render()'); }),
  S_('today-reasons-busy', 'onboarded', async p => { await p.locator('[data-a="picks"]').click(); await sleep(1100); }),

  // Swipe
  S_('swipe-enriching-busy', 'onboarded', async p => { await clickA(p, 'tab', 'swipe'); await sleep(500); }),
  S_('swipe-start', 'onboarded', async p => { await toSwipe(p); }),
  S_('swipe-mid-batch', 'onboarded', async p => { await toSwipe(p); for (const a of ['like', 'nope', 'cur', 'like']) { await clickA(p, 'sw', a); await sleep(200); } await sleep(1400); }),
  S_('swipe-dragging', 'onboarded', async p => {
    await toSwipe(p); const box = await p.locator('#topcard').boundingBox();
    await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await p.mouse.down(); await p.mouse.move(box.x + box.width / 2 + 110, box.y + box.height / 2 + 10, { steps: 8 }); await sleep(100); }, { noRelease: true }),
  S_('swipe-detail-sheet', 'onboarded', async p => { await toSwipe(p); await p.locator('#topcard').click(); await sleep(350); }),
  S_('swipe-out-of-cards', 'onboarded', async p => { await p.evaluate('S.seen = DISHES.map(d => d.id); S.swipe = { batch: [], acts: [], n: 0 }; UI.tab = "swipe"; render()'); await sleep(200); }),
  S_('picks-refreshed-calculating', 'onboarded', async p => { await toSwipe(p); for (let i = 0; i < 10; i++) { await clickA(p, 'sw', ['like', 'nope', 'cur'][i % 3]); await sleep(150); } await sleep(1300); }),
  S_('picks-refreshed-sheet', 'onboarded', async p => { await toSwipe(p); for (let i = 0; i < 10; i++) { await clickA(p, 'sw', ['like', 'nope', 'cur'][i % 3]); await sleep(150); } await sleep(4200); }),
  S_('swipe-after-refresh-tab-dot', 'onboarded', async p => { await toSwipe(p); for (let i = 0; i < 10; i++) { await clickA(p, 'sw', ['like', 'nope', 'cur'][i % 3]); await sleep(150); } await sleep(4200); await p.locator('#rf-more').click(); await sleep(1600); }),

  // My Taste
  S_('mytaste-new-user', 'onboarded', async p => { await clickA(p, 'tab', 'taste'); }, { full: true }),
  S_('mytaste', 'lived', async p => { await clickA(p, 'tab', 'taste'); }, { full: true }),
  S_('mytaste-ledger-open', 'lived', async p => { await clickA(p, 'tab', 'taste'); for (const k of ['loved', 'want', 'nope']) await clickA(p, 'acc', k); await p.evaluate('document.querySelector(".acc").scrollIntoView({block:"start"})'); await sleep(200); }, { full: true }),
  S_('mytaste-passport', 'lived', async p => { await clickA(p, 'tab', 'taste'); await p.evaluate('document.getElementById("pp").scrollIntoView({block:"start"})'); await sleep(200); }),
  S_('mytaste-passport-all', 'lived', async p => { await clickA(p, 'tab', 'taste'); await clickA(p, 'passport-all'); }),
  // Tolerance bands: specified in design.md 9.3 and coded (trackHTML) but NOT mounted by the prototype's
  // renderTaste(). Mounted here with the prototype's own trackHTML + CSS so there is a reference picture.
  S_('mytaste-tolerance-bands-unmounted', 'lived', async p => {
    await clickA(p, 'tab', 'taste');
    await p.evaluate(`(() => { const P = S.profiles.m; S.changed = [BAND_DIMS[1][1]];
      const sec = document.createElement('section'); sec.className = 'section';
      sec.innerHTML = '<h2>Your comfort zone</h2><div class="panel">' + BAND_DIMS.map(b => trackHTML(b, P)).join('') + '</div><button class="link" data-a="explain">What do these mean?</button>';
      document.querySelector('.idcard').after(sec); sec.scrollIntoView({ block: 'start' }); })()`); await sleep(200); }),
  S_('mytaste-explain-sheet', 'lived', async p => { await clickA(p, 'tab', 'taste'); await p.evaluate(`(() => { const b = document.createElement('button'); b.dataset.a = 'explain'; b.id = 'xx'; document.body.appendChild(b); b.click(); })()`); await sleep(300); }),
  S_('mytaste-settings', 'lived', async p => { await clickA(p, 'tab', 'taste'); await clickA(p, 'settings'); }),
  S_('mytaste-start-over-confirm', 'lived', async p => { await clickA(p, 'tab', 'taste'); await clickA(p, 'settings'); await p.locator('[data-st="reset"]').click(); await sleep(250); }),
  S_('mytaste-undo-toast', 'lived', async p => { await clickA(p, 'tab', 'taste'); await clickA(p, 'acc', 'nope'); await p.locator('[data-a="l-undo"]').first().click(); await sleep(300); }),

  // Feedback ("How was it?")
  S_('feedback-sheet', 'feedback', async () => { await sleep(900); }),
  S_('feedback-not-for-me-reasons', 'feedback', async p => { await sleep(900); await p.locator('[data-f="nfm"]').click(); await sleep(200); await p.locator('[data-c="spicy"]').click(); await sleep(150); }),
];

// ---------- run ----------
const launchOpts = process.env.PW_CHROME ? { executablePath: process.env.PW_CHROME } : {};
const browser = await chromium.launch(launchOpts);
const errors = [];

async function newPage(theme, initArgs) {
  const ctx = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 2, colorScheme: theme, isMobile: true, hasTouch: false });
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push(`${theme}: ${e.message}`));
  await page.clock.setFixedTime(FIXED_TIME);
  await page.addInitScript(initStubs, { state: null, recipeDelay: 600, noClaude: false, ...initArgs });
  return { ctx, page };
}

// Build the base states once.
async function buildState(kind) {
  const { ctx, page } = await newPage('light', {});
  await page.goto(URL); await fonts(page);
  await onboard(page); await clickA(page, 'ob-finish'); await sleep(5600);
  await page.locator('#rv-go').click(); await sleep(1500);
  if (kind === 'lived') { await page.evaluate(LIVED_IN); await sleep(400); }
  if (kind === 'feedback') {
    await page.evaluate(`(() => { const id = S.today.cook[0].o; S.pendingFb = [{ id, at: Date.now() - 2 * 3600e3 }]; save(); })()`); await sleep(400);
  }
  const json = await page.evaluate(k => localStorage.getItem(k), LS_KEY);
  await ctx.close();
  return json;
}
const states = {};
for (const k of ['onboarded', 'lived', 'feedback']) states[k] = await buildState(k);

for (const theme of THEMES) {
  const dir = path.join(OUT, theme); fs.mkdirSync(dir, { recursive: true });
  for (const sc of scenarios) {
    if (ONLY && !ONLY.has(sc.name)) continue;
    const { ctx, page } = await newPage(theme, { state: sc.state ? states[sc.state] : null, recipeDelay: sc.recipeDelay ?? 600, noClaude: !!sc.noClaude });
    try {
      await page.goto(URL); await fonts(page); await sleep(300);
      await sc.run(page);
      await sleep(150);
      await page.screenshot({ path: path.join(dir, `${sc.name}.png`) });
      if (sc.full) await page.screenshot({ path: path.join(dir, `${sc.name}-full.png`), fullPage: true });
      console.log('wrote', theme, sc.name);
    } catch (e) { errors.push(`${theme} ${sc.name}: ${e.message.split('\n')[0]}`); console.log('FAILED', theme, sc.name, e.message.split('\n')[0]); }
    await ctx.close();
  }
}
await browser.close();
if (errors.length) { console.log('\nPage/script errors:'); for (const e of [...new Set(errors)]) console.log(' -', e); }
