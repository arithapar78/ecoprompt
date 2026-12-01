// The widget matrix trace (dev only) must never carry text. Two checks:
//  1. every crate::matrix::event(...) call in Rust uses only allow-listed field names
//     (counts, booleans, geometry, outcome, app name, scrubbed reason);
//  2. the report renders a fixture without crashing and echoes no unexpected strings.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { render } from '../scripts/matrix.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const SRC = join(here, '..', 'src-tauri', 'src');
const ALLOWED = new Set(['app', 'result', 'secure', 'usable', 'x', 'y', 'w', 'h', 'reason', 'fx', 'fy', 'fw', 'fh', 'ox', 'oy',
  'prefill_chars', 'chars', 'replace', 'outcome', 'prev_clipboard_chars', 'clipboard_restored', 'front_was_target']);

function walk(d) { return readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : p.endsWith('.rs') ? [p] : []; }); }
let calls = 0;
for (const f of walk(SRC).filter((p) => !p.endsWith('matrix.rs'))) {
  const s = readFileSync(f, 'utf8');
  for (const m of s.matchAll(/matrix::event\(\s*"[a-z_]+",\s*json!\(\{([\s\S]*?)\}\)\s*\)/g)) {
    calls++;
    for (const k of m[1].matchAll(/"([a-z_]+)"\s*:/g)) assert.ok(ALLOWED.has(k[1]), `${f}: matrix field "${k[1]}" is not allow-listed`);
  }
}
assert.ok(calls >= 6, `expected >= 6 matrix::event call sites, found ${calls} (test would be vacuous)`);

const t0 = 1000;
const table = render([
  { t: t0, ev: 'row_start', row: 'notes' }, { t: t0 + 1, ev: 'probe', app: 'Notes', result: 'found', secure: false, usable: true, x: 0, y: 0, w: 600, h: 300 },
  { t: t0 + 2, ev: 'orb_shown', fx: 0, fy: 0, fw: 600, fh: 300, ox: 540, oy: 250 }, { t: t0 + 3, ev: 'open', prefill_chars: 12 },
  { t: t0 + 4, ev: 'insert', chars: 40, outcome: 'inserted', clipboard_restored: true }, { t: t0 + 5, ev: 'row_end', row: 'notes' },
  { t: t0 + 6, ev: 'answers', row: 'notes', orb_shown: true, landed: true },
]);
assert.match(table, /Notes \| yes/);
assert.match(table, /yes \(auto\)/);
console.log(`matrix privacy OK: ${calls} Rust call sites use only allow-listed fields; report renders`);
