#!/usr/bin/env node
// Measure the Flavor Hunter prototype in the browser and write docs/design/prototype-tokens.json:
//   - every CSS custom property, COMPUTED for the light and the dark theme (the prototype follows
//     prefers-color-scheme; :root[data-theme] can force one), and
//   - computed type, colour, radius, spacing, border and shadow of each component, per theme,
//     measured on the screen where the component is shown.
// Never transcribe these values from the HTML by hand: several rules override earlier ones.
//
// Run from a scratch folder with @playwright/test installed (see capture_prototype.mjs):
//   PROTO_URL=http://127.0.0.1:3217/index.html [PW_CHROME=...] \
//     node <repo>/docs/design/extract_prototype_tokens.mjs > <repo>/docs/design/prototype-tokens.json
import { createRequire } from 'node:module';
import path from 'node:path';
const require = createRequire(path.join(process.cwd(), 'package.json'));
const { chromium } = require('@playwright/test');

const URL = process.env.PROTO_URL || 'http://127.0.0.1:3217/index.html';
const VIEWPORT = { width: 390, height: 844 };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const PROPS = ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'color', 'backgroundColor',
  'borderTopWidth', 'borderTopStyle', 'borderTopColor', 'borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomLeftRadius',
  'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'gap', 'width', 'height', 'minHeight', 'boxShadow', 'transform', 'opacity'];

// Which screen each component is measured on.
const PROBES = {
  today: ['body', '.screen', '.topbar', '.hello', '.ask', '.htile', '.htile[aria-checked="true"]', '.htile .lb', '.btn.secondary', '.pickhead .t2',
    '.seg', '.seg button[aria-pressed="true"]', '.seg button[aria-pressed="false"]', '.seg .tdot', '.dcard', '.dcard.dish', '.dish .dh', '.origin', '.sticker.home', '.sticker.new',
    '.dish .bowl', '.dish .dn', '.dish .desc', '.dish .metaline', '.dish .why', '.dish .why b', '.flv', '.flv .fk', '.flv .dots i', '.flv .fn.good', '.cat.flavor', '.cat.diet',
    '.tc.ok', '.tc.warn', '.tc.tex', '.btn.primary', '.roundbtn', '.swaplbl', '.chips.scroll .chip', '.tabbar', '.tab', '.tab[aria-current="page"]', '.tab .caption'],
  swipe: ['.swipe-screen', '.t1', '.iconbtn', '.slots span', '.slots span.cur-slot', '.deck', '.scard.top', '.scard.dish .dn', '.stamp-lbl.like', '.act', '.act.nope .c', '.act.cur .c', '.act.like .c', '.act .caption'],
  taste: ['.idcard', '.idcard .lvl', '.idcard .who', '.idtag', '.idcard .stat', '.lbar', '.section h2', '.panel', '.rule', '.rh', '.rule .chip', '.rule .chip[aria-pressed="true"]',
    '.acc > button', '.acc .cnt', '.passport', '.stamp', '.stamp .sn', '.stamp.empty', '.field.sm'],
  sheet: ['.backdrop', '.sheet', '.grab', '.sheet .t1', '.field', '.kv'],
  toast: ['.toast', '.toast .tx', '.toast button'],
  onboarding: ['.ob', '.ob .steps i', '.ob .steps i.on', '.ob .t1', '.field', '.clist', '.clist button', '.btn.ghost', '.btn[disabled]'],
  cover: ['.cover', '.cv-name', '.cv-slogan', '.cv-badge', '.btn.mango'],
};

const launchOpts = process.env.PW_CHROME ? { executablePath: process.env.PW_CHROME } : {};
const browser = await chromium.launch(launchOpts);
const out = { source: 'flavor-hunter-prototype.html (v2 visual pass), served locally, measured with Playwright Chromium',
  viewport: VIEWPORT, measuredOn: new Date().toISOString().slice(0, 10),
  activeTheme: 'No theme attribute is set at load; :root follows prefers-color-scheme (light by default). :root[data-theme="light"|"dark"] forces one. Both are measured.',
  themes: {} };

async function clickA(page, a, v) { await page.locator(v ? `[data-a="${a}"][data-v="${v}"]` : `[data-a="${a}"]`).first().click(); await sleep(250); }
async function measure(page, sels) {
  return page.evaluate(({ sels, PROPS }) => {
    const res = {};
    for (const sel of sels) {
      const el = document.querySelector(sel);
      if (!el) { res[sel] = null; continue; }
      const cs = getComputedStyle(el);
      res[sel] = Object.fromEntries(PROPS.map(p => [p, cs[p]]).filter(([, v]) => v && v !== 'none' && v !== 'normal' && v !== '0px' && v !== 'auto' && v !== 'rgba(0, 0, 0, 0)' && v !== 'solid 0px'));
    }
    return res;
  }, { sels, PROPS });
}

for (const theme of ['light', 'dark']) {
  const ctx = await browser.newContext({ viewport: VIEWPORT, colorScheme: theme });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date('2026-12-18T18:30:00'));
  await page.addInitScript(() => {
    let seed = 7; // same seeded Math.random as capture_prototype.mjs, so both themes get the same picks
    Math.random = () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    window.claude = { use: async () => null };
  });
  await page.goto(URL); await page.evaluate(() => document.fonts.ready); await sleep(300);
  const t = { components: {} };
  t.customProperties = await page.evaluate(() => {
    const names = new Set();
    const walk = rules => { for (const r of rules) { if (r.style) for (const n of r.style) if (n.startsWith('--')) names.add(n); if (r.cssRules) walk(r.cssRules); } };
    for (const s of document.styleSheets) { try { walk(s.cssRules); } catch (e) { } }
    const cs = getComputedStyle(document.documentElement);
    return Object.fromEntries([...names].sort().map(n => [n, cs.getPropertyValue(n).trim()]));
  });
  t.components.cover = await measure(page, PROBES.cover);
  await clickA(page, 'cover-start');
  t.components.onboarding = await measure(page, PROBES.onboarding);
  // onboarding -> Today
  await page.locator('#ob-q').fill('Philippines'); await sleep(200); await clickA(page, 'ob-home', 'PH'); await clickA(page, 'ob-next');
  for (const q of ['Adobo', 'Sinigang', 'Pho']) { await page.locator('#ob-dish').fill(q); await sleep(250); await page.locator('[data-a="fav-pick"]').first().click(); await sleep(200); }
  await clickA(page, 'ob-next'); await clickA(page, 'ob-next'); await clickA(page, 'ob-heat', 'medium');
  await clickA(page, 'ob-finish'); await sleep(5400); await page.locator('#rv-go').click(); await sleep(600);
  await clickA(page, 'mode', 'cook');
  t.components.today = await measure(page, PROBES.today);
  await page.locator('[data-a="eat"]').first().click(); await sleep(300);
  t.components.toast = await measure(page, PROBES.toast);
  await clickA(page, 'tab', 'swipe'); await sleep(300);
  t.components.swipe = await measure(page, PROBES.swipe);
  await clickA(page, 'tab', 'taste');
  t.components.taste = await measure(page, PROBES.taste);
  await clickA(page, 'settings');
  t.components.sheet = await measure(page, PROBES.sheet);
  out.themes[theme] = t;
  await ctx.close();
}
await browser.close();

// Summaries a human can scan: distinct values used across all measured components (light theme).
const L = out.themes.light.components, all = Object.values(L).flatMap(g => Object.values(g).filter(Boolean));
const distinct = (key, f = x => x) => [...new Set(all.map(s => s[key]).filter(Boolean).map(f))].sort((a, b) => parseFloat(a) - parseFloat(b));
out.summary = {
  fontFamilies: [...new Set(all.map(s => s.fontFamily).filter(Boolean))],
  fontSizes: distinct('fontSize'),
  fontWeights: distinct('fontWeight'),
  radii: distinct('borderTopLeftRadius'),
  paddings: [...new Set(all.flatMap(s => [s.paddingTop, s.paddingRight, s.paddingBottom, s.paddingLeft]).filter(Boolean))].sort((a, b) => parseFloat(a) - parseFloat(b)),
  gaps: distinct('gap'),
  borderWidths: distinct('borderTopWidth'),
  shadows: [...new Set(all.map(s => s.boxShadow).filter(Boolean))],
};
console.log(JSON.stringify(out, null, 2));
