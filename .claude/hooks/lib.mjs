// Shared helpers for the Claude Code hooks in this folder. No dependencies; Node 24.
// Each hook exports a pure `decide(input)` function (tested by *.test.mjs) and runs `runHook` when executed.
// Hooks never print secret values and exit 0 with no output when they have nothing to say.

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** True when the module at `metaUrl` is the script Node was started with. */
export function isMain(metaUrl) {
  return Boolean(process.argv[1]) && metaUrl === pathToFileURL(process.argv[1]).href;
}

/** Reads the hook's JSON input from stdin; returns {} when stdin is empty or not JSON. */
export function readInput() {
  try {
    const raw = readFileSync(0, 'utf8');
    return raw.trim() ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

/**
 * Runs a hook: reads stdin, calls `decide`, prints its JSON output (if any) and exits 0.
 * A hook bug must never break the session, so errors are swallowed (exit 0, no output).
 */
export async function runHook(decide) {
  try {
    const out = await decide(readInput());
    if (out) process.stdout.write(JSON.stringify(out) + '\n');
  } catch {
    // Fail open: a broken hook must not stop the agent. The tests cover every decision path.
  }
  process.exit(0);
}

/** PreToolUse output that denies (`deny`) or asks the human (`ask`), with a reason shown to the model. */
export function preToolUse(decision, reason) {
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: decision,
      permissionDecisionReason: reason,
    },
  };
}

/**
 * Splits a shell command into simple-command segments on ;, &&, ||, |, & and newlines.
 * Quoted text is kept inside its segment. Good enough for guard rules; not a full shell parser.
 */
export function segments(command) {
  const out = [];
  let cur = '';
  let quote = null;
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote) {
      cur += c;
      if (c === quote) quote = null;
      else if (c === '\\' && quote === '"' && i + 1 < command.length) cur += command[++i];
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      cur += c;
    } else if (c === '\\' && i + 1 < command.length) {
      cur += c + command[++i];
    } else if (c === ';' || c === '\n' || c === '|' || c === '&') {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
      if ((c === '|' || c === '&') && command[i + 1] === c) i++;
    } else {
      cur += c;
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** Splits one segment into words, removing quotes. */
export function words(segment) {
  const out = [];
  let cur = '';
  let quote = null;
  let has = false;
  for (let i = 0; i < segment.length; i++) {
    const c = segment[i];
    if (quote) {
      if (c === quote) quote = null;
      else cur += c;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      has = true;
    } else if (c === '\\' && i + 1 < segment.length) {
      cur += segment[++i];
      has = true;
    } else if (/\s/.test(c)) {
      if (has || cur) out.push(cur);
      cur = '';
      has = false;
    } else {
      cur += c;
      has = true;
    }
  }
  if (has || cur) out.push(cur);
  return out;
}
