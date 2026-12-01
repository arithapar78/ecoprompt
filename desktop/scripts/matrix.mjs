#!/usr/bin/env node
// Dev-only widget test matrix driver. See docs/WIDGET-MATRIX.md.
//   node scripts/matrix.mjs run      guided session: one pass through every row
//   node scripts/matrix.mjs report   rebuild the table from the trace (no prompts)
// The app (started with ECOPROMPT_MATRIX=1) writes the trace; this script only adds row
// markers and your y/n answers, then merges them. Never records text, only lengths/roles.
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import readline from 'node:readline/promises';

const DIR = join(homedir(), 'Library', 'Logs', 'com.learntav.ecoprompt');
const TRACE = join(DIR, 'matrix.jsonl');
const OUT = join(DIR, 'matrix-report.md');

export const ROWS = [
  { id: 'chatgpt-app',  name: 'ChatGPT desktop app',    how: 'Open ChatGPT.app, click the message box.' },
  { id: 'claude-app',   name: 'Claude desktop app',     how: 'Open Claude.app, click the message box.' },
  { id: 'chatgpt-web',  name: 'chatgpt.com in Chrome',  how: 'Chrome, chatgpt.com, click the message box.' },
  { id: 'claude-safari',name: 'claude.ai in Safari',    how: 'Safari, claude.ai, click the message box.' },
  { id: 'gemini',       name: 'gemini.google.com in Arc or Edge', how: 'Arc or Edge, gemini.google.com, click the prompt box.' },
  { id: 'slack',        name: 'Slack message box',      how: 'Slack.app, click a channel message box.' },
  { id: 'notes',        name: 'Notes',                  how: 'Notes.app, new note, click in the body.' },
  { id: 'vscode',       name: 'VS Code chat panel',     how: 'VS Code, open the Copilot or Claude chat panel, click its input.' },
  { id: 'fullscreen',   name: 'A full-screen app',      how: 'Make one of the above full-screen (green button), click its text box.' },
  { id: 'password',     name: 'A password field (must NOT show)', how: 'Any login page or System Settings password sheet; click the password field. The orb must NOT appear.', negative: true },
];

const STEPS = `In the row's app, in this order:
  1. Type or paste ~10 words of text in the box first, so there is something to load.
  2. Put a marker on the clipboard now: in any app copy the word MARKER (Cmd+C).
  3. Wait for the orb. Click it (Open). Check the box text appears in the panel.
  4. Click Optimize, then Insert.
  5. Look: did the text land in the box? Then paste (Cmd+V) somewhere: do you get MARKER back?`;

const now = () => Date.now();
const mark = (o) => appendFileSync(TRACE, JSON.stringify({ t: now(), ...o }) + '\n');

function readTrace() {
  if (!existsSync(TRACE)) return [];
  return readFileSync(TRACE, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
}

const yn = async (rl, q) => {
  for (;;) {
    const a = (await rl.question(`  ${q} [y/n/-=n.a.] `)).trim().toLowerCase();
    if (a === 'y') return true;
    if (a === 'n') return false;
    if (a === '-' || a === '') return null;
  }
};

async function run() {
  mkdirSync(DIR, { recursive: true });
  if (existsSync(TRACE) && readFileSync(TRACE, 'utf8').trim()) {
    const bak = TRACE.replace('.jsonl', `-${now()}.jsonl`);
    renameSync(TRACE, bak);
    console.log(`(old trace moved to ${bak})`);
  }
  writeFileSync(TRACE, '');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  console.log('Is the app running with ECOPROMPT_DEBUG=1 ECOPROMPT_MATRIX=1 and Accessibility granted? Check the app log shows "matrix trace on".');
  await rl.question('Press Enter to start. ');
  for (const [i, r] of ROWS.entries()) {
    console.log(`\n=== Row ${i + 1}/${ROWS.length}: ${r.name} ===\n${r.how}`);
    if (r.negative) console.log('Click the password field. Do NOT type a real password. Wait ~3 s, check the orb does not appear.');
    else console.log(STEPS);
    const skip = (await rl.question('Press Enter when ready to start this row (s = skip row). ')).trim().toLowerCase() === 's';
    if (skip) { mark({ ev: 'row_skip', row: r.id }); continue; }
    mark({ ev: 'row_start', row: r.id });
    await rl.question('Do the steps now. Press Enter HERE when finished. ');
    mark({ ev: 'row_end', row: r.id });
    const ans = r.negative
      ? { orb_absent: await yn(rl, 'Orb did NOT appear on that field?') }
      : {
          orb_shown: await yn(rl, 'Orb appeared?'),
          orb_position_ok: await yn(rl, 'Orb sat sensibly on/near the box?'),
          loaded_ok: await yn(rl, 'Open loaded your existing box text?'),
          landed: await yn(rl, 'Insert put the text in the box?'),
          marker_back: await yn(rl, 'Cmd+V afterwards gave back MARKER?'),
        };
    const note = (await rl.question('  Anything odd? (one line, or Enter) ')).trim().slice(0, 200);
    mark({ ev: 'answers', row: r.id, ...ans, note });
  }
  rl.close();
  report();
}

function overlaps(o) {
  // Orb window is 48x48 at (ox,oy); field rect (fx,fy,fw,fh). Fine if orb centre is inside the field.
  const cx = o.ox + 24, cy = o.oy + 24;
  return cx >= o.fx - 4 && cx <= o.fx + o.fw + 4 && cy >= o.fy - 4 && cy <= o.fy + o.fh + 4;
}

export function summarize(events) {
  const rows = [];
  for (const r of ROWS) {
    const s = events.find((e) => e.ev === 'row_start' && e.row === r.id);
    const e = events.find((x) => x.ev === 'row_end' && x.row === r.id);
    const skipped = events.some((x) => x.ev === 'row_skip' && x.row === r.id);
    const ans = events.find((x) => x.ev === 'answers' && x.row === r.id) || {};
    if (!s || !e) { rows.push({ r, skipped, missing: true }); continue; }
    const win = events.filter((x) => x.t >= s.t && x.t <= e.t && !x.row);
    const shown = win.filter((x) => x.ev === 'orb_shown');
    const probes = win.filter((x) => x.ev === 'probe');
    const found = probes.filter((p) => p.result === 'found');
    const reasons = {};
    for (const p of probes.filter((p) => p.result === 'none')) reasons[p.reason] = (reasons[p.reason] || 0) + 1;
    const opens = win.filter((x) => x.ev === 'open');
    const ins = win.filter((x) => x.ev === 'insert');
    rows.push({ r, ans, shown, found, reasons, opens, ins, apps: [...new Set(found.map((f) => f.app).filter(Boolean))],
      secureSeen: found.some((f) => f.secure), geomOk: shown.length ? shown.every(overlaps) : null });
  }
  return rows;
}

const mk = (v) => (v === true ? 'yes' : v === false ? 'NO' : '—');

export function render(events) {
  const rows = summarize(events);
  const L = [];
  L.push('| Target | Orb shows | Position | Loads text | Insert works | Clipboard restored | Notes |', '|---|---|---|---|---|---|---|');
  for (const x of rows) {
    if (x.missing) { L.push(`| ${x.r.name} | ${x.skipped ? 'skipped' : 'not run'} | | | | | |`); continue; }
    if (x.r.negative) {
      const bad = x.shown.length > 0;
      L.push(`| ${x.r.name} | ${bad ? 'NO (orb showed: FAIL)' : 'hidden (pass)'} | | | | | secure seen by probe: ${x.secureSeen}${x.ans.note ? '; ' + x.ans.note : ''} |`);
      continue;
    }
    const ins = x.ins[x.ins.length - 1];
    const loaded = x.opens.length ? `${x.opens[x.opens.length - 1].prefill_chars} chars` : 'never opened';
    const restored = ins ? (ins.clipboard_restored === true ? 'yes (auto)' : ins.clipboard_restored === false ? 'NO (auto)' : mk(x.ans.marker_back)) : '—';
    const notes = [];
    if (x.apps.length) notes.push(`app=${x.apps.join('/')}`);
    if (ins) notes.push(`insert=${ins.outcome} ${ins.chars}ch`);
    const top = Object.entries(x.reasons).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([k, n]) => `${n}× ${k}`);
    if (!x.shown.length && top.length) notes.push(`why no orb: ${top.join(' | ')}`);
    if (x.ans.note) notes.push(x.ans.note);
    L.push(`| ${x.r.name} | ${x.shown.length ? 'yes' : 'NO'} (you: ${mk(x.ans.orb_shown)}) | ${x.geomOk === null ? '—' : x.geomOk ? 'in field' : 'OFF'} (you: ${mk(x.ans.orb_position_ok)}) | ${loaded} (you: ${mk(x.ans.loaded_ok)}) | ${ins ? ins.outcome : 'no insert'} (you: ${mk(x.ans.landed)}) | ${restored} | ${notes.join('; ')} |`);
  }
  return L.join('\n');
}

function report() {
  const ev = readTrace();
  if (!ev.length) { console.log(`No trace at ${TRACE}. Was the app started with ECOPROMPT_MATRIX=1?`); return; }
  const out = render(ev);
  writeFileSync(OUT, out + '\n');
  console.log('\n' + out + `\n\nSaved: ${OUT}\nPaste that table (and the file ${TRACE} if I ask) back to Claude.`);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const cmd = process.argv[2];
  if (cmd === 'run') await run();
  else if (cmd === 'report') report();
  else console.log('usage: node scripts/matrix.mjs run | report');
}
