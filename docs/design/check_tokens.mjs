#!/usr/bin/env node
// Design token check for Flavor Hunter. No dependencies; Node 24.
//
// Why: hand-copied tokens drift, and a summary (DESIGN.md) can silently disagree with the code.
// This script makes four sources agree and fails (exit 1) on any difference:
//   1. docs/design/token-map.json      machine-readable token list (the spec in data form)
//   2. apps/web/src/app/tokens.css     the only place the app defines colours and sizes
//   3. docs/DESIGN.md                  token tables (every row whose first cell is a `--token`)
//   4. docs/design/prototype-tokens.json  COMPUTED prototype values (light + dark), for the brand
//      colours the audit keeps; never read values from the prototype HTML by hand. A token marked "chosen"
//      (the accent, DESIGN 1 and 4.2) is not in the prototype: it is never compared with it, must be
//      in at least one contrast pair, and its pairs are printed with their ratios.
// It also checks WCAG contrast for the text/background pairs listed in token-map.json (both themes)
// and scans apps/web/src for hard-coded colours and arbitrary sizes outside tokens.css.
//
// Usage (from the repo root or anywhere):  node docs/design/check_tokens.mjs
// Runs in `npm test` (apps/web/src/design/tokens.test.ts), so CI runs it on every PR.

import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const P = {
  map: path.join(here, 'token-map.json'),
  proto: path.join(here, 'prototype-tokens.json'),
  css: path.join(root, 'apps/web/src/app/tokens.css'),
  design: path.join(root, 'docs/DESIGN.md'),
  src: path.join(root, 'apps/web/src'),
};

const problems = [];
const fail = (kind, msg) => problems.push(`${kind.padEnd(9)} ${msg}`);

function normalize(v) {
  return String(v)
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/\s*,\s*/g, ',')
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')')
    .replace(/(?<![0-9])0\./g, '.');
}

function declarations(text) {
  const out = {};
  for (const m of text.matchAll(/(--[A-Za-z0-9_-]+)\s*:\s*([^;{}]+);/g)) out[m[1]] = m[2].replace(/\s+/g, ' ').trim();
  return out;
}

function parseCss(file) {
  const text = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const start = text.search(/@media\s*\(prefers-color-scheme:\s*dark\)\s*\{/);
  let darkText = '';
  let lightText = text;
  if (start >= 0) {
    let i = text.indexOf('{', start) + 1;
    let depth = 1;
    const from = i;
    while (depth > 0 && i < text.length) {
      if (text[i] === '{') depth++;
      else if (text[i] === '}') depth--;
      i++;
    }
    darkText = text.slice(from, i - 1);
    lightText = text.slice(0, start) + text.slice(i);
  }
  return { light: declarations(lightText), dark: declarations(darkText) };
}

// Expected values per theme from the map entry.
function expected(entry) {
  if ('value' in entry) return { light: entry.value, dark: entry.value };
  return { light: entry.light, dark: entry.dark ?? entry.light };
}

function resolve(value, theme, css) {
  let v = value;
  for (let n = 0; n < 5; n++) {
    const m = /^var\((--[A-Za-z0-9_-]+)\)$/.exec(String(v).trim());
    if (!m) break;
    v = theme === 'dark' ? (css.dark[m[1]] ?? css.light[m[1]]) : css.light[m[1]];
  }
  return v;
}

// ---- colour maths for contrast ------------------------------------------------------------
function parseColor(v) {
  const s = normalize(v);
  let m = /^#([0-9a-f]{6})$/.exec(s);
  if (m) return [0, 2, 4].map(i => parseInt(m[1].slice(i, i + 2), 16)).concat(1);
  m = /^rgba?\(([\d.]+),([\d.]+),([\d.]+)(?:,([\d.]+))?\)$/.exec(s);
  if (m) return [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]];
  return null;
}
const over = (fg, bg) => [0, 1, 2].map(i => fg[i] * fg[3] + bg[i] * (1 - fg[3])).concat(1);
function luminance(c) {
  const f = x => {
    x /= 255;
    return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
}
const ratio = (a, b) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

// ---- DESIGN.md token rows ----------------------------------------------------------------
function designRows(file) {
  const rows = {};
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = /^\|\s*`(--[A-Za-z0-9_-]+)`\s*\|(.*)$/.exec(line);
    if (!m) continue;
    rows[m[1]] = [...m[2].matchAll(/`([^`]+)`/g)].map(x => x[1]);
  }
  return rows;
}

function main() {
  const map = JSON.parse(readFileSync(P.map, 'utf8'));
  const proto = JSON.parse(readFileSync(P.proto, 'utf8')).themes;
  const css = parseCss(P.css);
  const design = designRows(P.design);
  const tokens = map.tokens;
  let checked = 0;

  for (const [name, entry] of Object.entries(tokens)) {
    checked++;
    const exp = expected(entry);
    if (entry.chosen) {
      if (entry.prototype) fail('CHOSEN', `${name} is chosen, so it must not name a prototype property (${entry.prototype})`);
      if (!map.contrast.some(p => p.text === name || p.on.includes(name)))
        fail('CHOSEN', `${name} is chosen but has no contrast pair in token-map.json`);
    }
    for (const theme of ['light', 'dark']) {
      const app = theme === 'dark' ? (css.dark[name] ?? css.light[name]) : css.light[name];
      if (app === undefined) {
        fail('MISSING', `${name} is not declared in tokens.css`);
        break;
      }
      if (normalize(app) !== normalize(exp[theme]))
        fail('MISMATCH', `${name} (${theme}) tokens.css: ${app}  token-map: ${exp[theme]}`);
      if (entry.prototype) {
        const pv = proto[theme]?.customProperties?.[entry.prototype];
        if (!pv) fail('UNKNOWN', `${entry.prototype} has no computed ${theme} value in prototype-tokens.json`);
        else if (normalize(pv) !== normalize(exp[theme]))
          fail('PROTOTYPE', `${name} (${theme}) token-map: ${exp[theme]}  prototype ${entry.prototype}: ${pv}`);
      }
    }
    // DESIGN.md: every top-level token (not a --line-height/--font-weight sub-token) has one table row.
    if (name.slice(2).includes('--')) continue;
    const row = design[name];
    if (!row) {
      fail('UNDOC', `${name} has no row in docs/DESIGN.md`);
      continue;
    }
    let want = 'value' in entry ? [entry.value] : entry.dark && entry.dark !== entry.light ? [entry.light, entry.dark] : [entry.light];
    if (name.startsWith('--text-')) {
      for (const sub of ['--line-height', '--font-weight']) if (tokens[name + sub]) want.push(expected(tokens[name + sub]).light);
    }
    const got = row.slice(0, want.length);
    if (got.length !== want.length || got.some((g, i) => normalize(g) !== normalize(want[i])))
      fail('DESIGN', `${name} DESIGN.md row shows ${JSON.stringify(row)}, expected ${JSON.stringify(want)}`);
  }

  // Nothing in tokens.css or DESIGN.md that the map does not know.
  for (const name of new Set([...Object.keys(css.light), ...Object.keys(css.dark)]))
    if (!tokens[name]) fail('UNMAPPED', `${name} is declared in tokens.css but not in token-map.json`);
  for (const name of Object.keys(design))
    if (!tokens[name]) fail('UNMAPPED', `${name} has a DESIGN.md row but is not in token-map.json`);

  // Contrast, both themes. "on" is a list of layers, top first (alpha layers are composited).
  const chosen = new Set(Object.keys(tokens).filter(n => tokens[n].chosen));
  const chosenResults = [];
  for (const pair of map.contrast) {
    for (const theme of ['light', 'dark']) {
      const val = n => resolve(theme === 'dark' ? (css.dark[n] ?? css.light[n]) : css.light[n], theme, css);
      const layers = pair.on.map(val).map(parseColor);
      const fg = parseColor(val(pair.text));
      if (!fg || layers.some(l => !l)) {
        fail('CONTRAST', `cannot parse colours for ${pair.text} on ${pair.on.join(' over ')} (${theme})`);
        continue;
      }
      let bg = layers[layers.length - 1];
      for (let i = layers.length - 2; i >= 0; i--) bg = over(layers[i], bg);
      const r = ratio(over(fg, bg), bg);
      if (chosen.has(pair.text) || pair.on.some(n => chosen.has(n)))
        chosenResults.push({ label: `${pair.text} on ${pair.on.join(' over ')} (${theme}, min ${pair.min})`, r });
      if (r < pair.min)
        fail('CONTRAST', `${pair.text} on ${pair.on.join(' over ')} (${theme}) is ${r.toFixed(2)}:1, needs ${pair.min}:1`);
    }
  }

  // No hard-coded colours or arbitrary sizes in app code outside tokens.css.
  const files = [];
  const walk = dir => {
    for (const f of readdirSync(dir)) {
      const p = path.join(dir, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(tsx?|css)$/.test(f) && !/\.test\.tsx?$/.test(f) && f !== 'tokens.css') files.push(p);
    }
  };
  walk(P.src);
  const colour = /#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b|\brgba?\(|\bhsla?\((?!\s*var\()/;
  const arbitrary = /-\[(?:#|\d|rgb|hsl)[^\]]*\]|\b\d+(?:\.\d+)?px\b/;
  for (const f of files) {
    readFileSync(f, 'utf8')
      .split('\n')
      .forEach((line, i) => {
        const rel = path.relative(root, f);
        if (colour.test(line)) fail('LITERAL', `${rel}:${i + 1} hard-coded colour: ${line.trim()}`);
        if (/\.tsx?$/.test(f) && arbitrary.test(line)) fail('LITERAL', `${rel}:${i + 1} arbitrary size or colour: ${line.trim()}`);
      });
  }

  for (const p of problems) console.log(p);
  if (chosenResults.length) {
    console.log('Chosen (not measured) colour pairs:');
    for (const { label, r } of chosenResults) console.log(`  ${r.toFixed(2)}:1  ${label}`);
    const low = chosenResults.reduce((a, b) => (b.r < a.r ? b : a));
    console.log(`  lowest: ${low.r.toFixed(2)}:1  ${low.label}`);
  }
  console.log(
    `${checked} tokens checked (${Object.values(tokens).filter(t => t.prototype).length} against the prototype), ` +
      `${map.contrast.length * 2} contrast pairs, ${files.length} source files scanned: ${problems.length} problem(s)`,
  );
  return problems.length ? 1 : 0;
}

process.exitCode = main();
