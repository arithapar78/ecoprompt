// Does the plugin really save money? Runs the same made-up jobs with and without it and compares the cost.
// Uses your Claude plan or API credit. From the repo folder, signed in to Claude Code:
//   node claude-plugin/bench/run.mjs            48 runs (8 jobs x 2 x 3)
//   node claude-plugin/bench/run.mjs --once     16 runs, a rough first look
// Plus one tiny warm-up run. Each run stops at about $0.50. Four jobs run at a time. Works on copies in the system temp folder (left there; the system
// clears them); never touches your files. Prints numbers only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const plugin = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = path.join(plugin, '..');
const REPEATS = process.argv.includes('--once') ? 1 : 3;
const MODEL = 'claude-sonnet-5-6';

const says = (...facts) => (dir, text) => facts.every(f => f.test(text));
const code = (file, check) => dir => spawnSync('node', ['--input-type=module', '-e',
  `import assert from 'node:assert/strict'; import * as m from ${JSON.stringify('file://' + path.join(dir, file))};${check}`],
  { timeout: 20000 }).status === 0;

// files: a tiny made-up project. No files: a copy of this repo, so Claude has to look around.
const JOBS = [
  { name: 'fix-bug', ask: 'The average in stats.mjs is wrong for an empty list: it should be 0. Fix it.',
    files: { 'stats.mjs': 'export function average(a) {\n  return a.reduce((x, y) => x + y, 0) / a.length;\n}\n' },
    ok: code('stats.mjs', 'assert.equal(m.average([]),0);assert.equal(m.average([1,3]),2)') },
  { name: 'add-function', ask: 'Add and export slugify(text) in text.mjs: lowercase, words joined with single dashes, no other symbols, no dash at the ends. Test it.',
    files: { 'text.mjs': 'export const upper = s => s.toUpperCase();\n' },
    ok: code('text.mjs', "assert.equal(m.slugify('  Hello, big   World! '),'hello-big-world')") },
  { name: 'refactor', ask: 'price.mjs repeats itself. Clean it up without changing what it does.',
    files: { 'price.mjs': 'export function price(kind, n) {\n  if (kind === "book") { if (n > 10) { return n * 12 * 0.9; } else { return n * 12; } }\n  if (kind === "pen") { if (n > 10) { return n * 2 * 0.9; } else { return n * 2; } }\n  return 0;\n}\n' },
    ok: code('price.mjs', "assert.equal(m.price('book',20),216);assert.equal(m.price('pen',5),10);assert.equal(m.price('x',5),0)") },
  { name: 'write-parser', ask: 'Create csv.mjs exporting parse(text): returns rows as arrays of strings, supports quoted fields with commas and doubled quotes. Test it.',
    files: { 'README.md': 'A small CSV reader.\n' },
    ok: code('csv.mjs', `assert.deepEqual(m.parse('a,"b,c","d""e"\\n1,2,3'),[['a','b,c','d"e'],['1','2','3']])`) },
  { name: 'find-interval', ask: 'How often does the browser extension report its measurements, and which file sets that?',
    ok: says(/\b30\b|30[, ]?000/, /content-script/) },
  { name: 'find-tokens', ask: 'How does the prompt optimizer count tokens? Give the formula and the file.',
    ok: says(/\/\s*4|divided by 4|four/i, /token-counter|prompt-optimizer/) },
  { name: 'explain-flow', ask: 'When someone clicks Optimize in the browser extension, what may be sent to a server, and when is nothing sent?',
    ok: says(/opt|consent|agree|shar/i, /count|number/i) },
  { name: 'compare', ask: 'Which optimizer files must stay identical between the browser extension and the desktop app, and what checks that?',
    ok: says(/prompt-optimizer/, /prompt-rules-db/, /sync|parity|npm test/i) },
];

const claude = (args, cwd) => new Promise(done => {
  const p = execFile('claude', args, { cwd, encoding: 'utf8', timeout: 600000, maxBuffer: 1 << 26 }, (error, stdout, stderr) => done({ error, stdout, stderr }));
  p.stdin.end();
});

async function once(job, withPlugin) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'eco-bench-')));
  if (job.files) for (const [f, s] of Object.entries(job.files)) fs.writeFileSync(path.join(dir, f), s);
  else {
    const tar = path.join(dir, 'repo.tar');
    execFileSync('git', ['-C', repo, 'archive', '-o', tar, 'HEAD', 'CLAUDE.md', 'extension', 'desktop/src', 'desktop/test', 'desktop/scripts', 'desktop/package.json']);
    execFileSync('tar', ['-xf', tar, '-C', dir]);
  }
  const args = ['-p', job.ask, '--model', MODEL, '--output-format', 'json', '--no-session-persistence', '--max-budget-usd', '0.50',
    '--permission-mode', 'acceptEdits', '--allowedTools', 'Read,Edit,Write,Grep,Glob,Bash(node *),Bash(ls *),Bash(grep *),Bash(cat *)'];
  if (withPlugin) args.push('--plugin-dir', plugin);
  const r = await claude(args, dir);
  let j;
  try { j = JSON.parse(r.stdout); } catch { throw new Error('Claude Code gave no result: ' + String(r.stderr || r.error).slice(0, 300)); }
  if (!j.total_cost_usd) throw new Error('Claude Code did not run: ' + String(j.result).slice(0, 300));
  return { cost: j.total_cost_usd, turns: j.num_turns, out: j.usage.output_tokens, ok: !j.is_error && job.ok(dir, String(j.result)) };
}

const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
const rows = [];
// The first run of the day pays to store Claude Code's own instructions; later runs reuse them.
// One tiny uncounted run first, so that cost does not land on one side by luck.
await once({ ask: 'Reply with ok.', files: {}, ok: () => true }, false);
const queue = Array.from({ length: REPEATS }, () => JOBS).flat();
async function worker() {
  for (let job; (job = queue.shift());) for (const on of Math.random() < 0.5 ? [true, false] : [false, true]) {
    const r = await once(job, on);
    rows.push({ job: job.name, on, ...r });
    console.log(`${job.name.padEnd(14)} ${on ? 'with   ' : 'without'} $${r.cost.toFixed(4)}  ${r.turns} turns  ${r.out} written  ${r.ok ? 'correct' : 'WRONG'}`);
  }
}
await Promise.all([worker(), worker(), worker(), worker()]);
const side = on => rows.filter(r => r.on === on);
const sum = (on, k) => side(on).reduce((a, r) => a + Number(r[k]), 0);
const change = k => (100 * (sum(true, k) / sum(false, k) - 1)).toFixed(1) + '%';
const perJob = JOBS.map(j => {
  const c = on => mean(side(on).filter(r => r.job === j.name).map(r => r.cost));
  return c(true) / c(false) - 1;
});
// Redraw the jobs many times to see how much of the result could be luck.
const boot = Array.from({ length: 5000 }, () => mean(perJob.map(() => perJob[Math.floor(Math.random() * perJob.length)]))).sort((a, b) => a - b);
const range = [boot[125], boot[4875]].map(n => (100 * n).toFixed(1) + '%');
console.log(`\nWith the plugin: cost ${change('cost')}, written tokens ${change('out')}, turns ${change('turns')}`);
console.log(`Average change per job, likely range: ${range.join(' to ')}`);
console.log(`Correct: ${sum(true, 'ok')} of ${side(true).length} with, ${sum(false, 'ok')} of ${side(false).length} without`);
console.log(boot[4875] < 0 && sum(true, 'ok') >= sum(false, 'ok') ? 'PASS: cheaper, and no less correct.' : 'NOT PROVEN: do not claim savings.');
