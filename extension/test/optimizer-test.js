// extension/test/optimizer-test.js
// Proof harness for the prompt optimizer. Run with:  node extension/test/optimizer-test.js
//
// Loads the browser globals the way popup.html does (rules-db → token-counter →
// optimizer) inside a vm context, then asserts on real prompts.

'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

// ── Load the extension libs in popup.html's script order ─────────────────────

const LIB = path.join(__dirname, '..', 'lib');
const FILES = ['prompt-rules-db.js', 'token-counter.js', 'prompt-optimizer.js'];

const source = FILES.map(f => fs.readFileSync(path.join(LIB, f), 'utf8')).join('\n;\n')
  // Top-level `const` in a vm script stays in the script's lexical scope, so
  // hand the bindings we need out to the context explicitly.
  + '\n;globalThis.__exports = { REMOVAL_PHRASES, REMOVAL_WORDS, FILLER_WORDS, countTokens };';

const sandbox = { window: {}, console };
vm.createContext(sandbox);
vm.runInContext(source, sandbox);

const { REMOVAL_PHRASES, REMOVAL_WORDS, countTokens } = sandbox.__exports;
const { optimizePrompt, protectSensitiveSegments } = sandbox.window.EcoPromptOptimizer;

// ── Tiny assertion helpers ───────────────────────────────────────────────────

let failures = 0;
let checks = 0;

function check(ok, label, detail) {
  checks++;
  if (!ok) {
    failures++;
    console.error(`  ✗ ${label}${detail ? `\n      ${detail}` : ''}`);
  }
  return ok;
}

// ── Removal-list leakage check ───────────────────────────────────────────────
// Reuses the optimizer's own protection pass so we only scan unprotected prose.

const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Entries that are legitimately reachable as substrings of surviving content
// (e.g. "a" inside a protected placeholder) are excluded by scanning the
// protected form, where code/URLs/numbers are already placeholders.
function survivingEntries(output) {
  const { protected: prose } = protectSensitiveSegments(output);
  const found = [];

  for (const phrase of REMOVAL_PHRASES) {
    const re = new RegExp('(^|[\\s,;])' + escapeRe(phrase) + '(?=$|[\\s,.!?;:\\-])', 'i');
    if (re.test(prose)) found.push(phrase);
  }
  for (const word of REMOVAL_WORDS) {
    const re = new RegExp('\\b' + escapeRe(word) + '\\b', 'i');
    if (re.test(prose)) found.push(word);
  }
  return found;
}

// ── Test prompts ─────────────────────────────────────────────────────────────

const CASES = [
  {
    name: 'Bug 1 regression — photosynthesis (was reverted to 0%)',
    input: "Hello there! I was hoping you could please write me a really detailed explanation of photosynthesis, it's for my school project. Thank you so much!",
    prose: true,
    mustContain: ['photosynthesis'],
    mustNotContain: ["'s", 'Hello', 'Thank you'],
  },
  {
    name: 'Bug 2 regression — two contractions (quote-protection freeze)',
    input: "Hey, can you write a poem about the ocean? It doesn't need to be long, but I'd love it if it rhymes.",
    prose: true,
    mustContain: ['poem', 'ocean', 'rhymes'],
    // The negation must survive — caveman rule: never flip meaning.
    mustContainRe: [/doesn'?t|does not/i],
  },
  {
    name: 'Fenced code block preserved byte-identical',
    input: "Hi! I was wondering if you could please help me debug this function, I'd really appreciate it:\n\n```js\nfunction add(a, b) {\n  return a + b;\n}\n```\n\nThanks so much!",
    prose: true,
    verbatim: ['```js\nfunction add(a, b) {\n  return a + b;\n}\n```'],
  },
  {
    name: 'URL preserved byte-identical',
    input: 'Could you please take a look at https://example.com/docs/api?v=2 and summarize the authentication section for me? Thanks a lot!',
    prose: true,
    verbatim: ['https://example.com/docs/api?v=2'],
    mustContain: ['summarize'],
  },
  {
    name: 'Numbers and units preserved',
    input: 'I was just wondering if you could basically explain why the server uses 512 MB of RAM and runs at 3.2 GHz, it would be really helpful. Thank you!',
    prose: true,
    verbatim: ['512 MB', '3.2 GHz'],
  },
  {
    name: 'ALL-CAPS prompt',
    input: 'HELLO THERE! I WAS REALLY HOPING YOU COULD PLEASE WRITE A VERY DETAILED SUMMARY OF THE FRENCH REVOLUTION. THANK YOU SO MUCH!',
    prose: true,
    mustContainRe: [/FRENCH REVOLUTION/i],
  },
  {
    name: 'Multiline prompt with a list',
    input: [
      'Hi there, I hope you are doing well!',
      '',
      'I was hoping you could please help me with the following, if it is not too much trouble:',
      '- First of all, explain what a closure is in JavaScript',
      '- Secondly, show a really simple example',
      '- Last but not least, list some common pitfalls',
      '',
      'Thanks so much in advance, I really appreciate it!',
    ].join('\n'),
    prose: true,
    mustContain: ['closure', 'JavaScript', 'pitfalls'],
  },
  {
    name: 'Negations must survive',
    input: 'Please write a summary that does not include any spoilers and never mentions the ending. Only use information from chapter one. Thank you!',
    prose: true,
    mustContainRe: [/\bnot\b/i, /\bnever\b/i, /\bOnly\b/i],
  },
  {
    name: 'Email address and file path preserved',
    input: 'Hey! Could you kindly check the config at /etc/nginx/nginx.conf and email the results to admin@example.com? Thanks a bunch!',
    prose: true,
    verbatim: ['/etc/nginx/nginx.conf', 'admin@example.com'],
  },
  {
    name: 'Double-quoted string preserved',
    input: 'I was wondering if you could please explain what "premature optimization is the root of all evil" actually means. Thanks!',
    prose: true,
    verbatim: ['"premature optimization is the root of all evil"'],
  },
  {
    name: 'Heavy politeness wrapper',
    input: "Good morning! I hope this email finds you well. If it's not too much trouble, and whenever you get a chance, I would really appreciate it if you could kindly translate this sentence into Spanish. No rush at all. Best regards!",
    prose: true,
    mustContain: ['Spanish'],
  },
  {
    name: 'Inline code preserved',
    input: 'Quick question — could you basically explain what `Array.prototype.flatMap()` does? I would really appreciate it, thanks so much!',
    prose: true,
    verbatim: ['`Array.prototype.flatMap()`'],
  },
];

// ── Run ──────────────────────────────────────────────────────────────────────

console.log('\nEcoPrompt optimizer — proof harness\n');

const rows = [];

for (const tc of CASES) {
  const output = optimizePrompt(tc.input);

  const inTok = countTokens(tc.input);
  const outTok = countTokens(output);
  const pct = inTok > 0 ? Math.round(((inTok - outTok) / inTok) * 100) : 0;

  console.log(`▸ ${tc.name}`);

  check(output.trim().length > 0, 'output is non-empty');

  if (tc.prose) {
    check(outTok < inTok, 'output tokens < input tokens', `in=${inTok} out=${outTok}`);
  }

  for (const frag of tc.verbatim || []) {
    check(output.includes(frag), `preserved byte-identical: ${JSON.stringify(frag.slice(0, 40))}`,
      `output: ${JSON.stringify(output)}`);
  }

  for (const frag of tc.mustContain || []) {
    check(output.includes(frag), `retains substance: ${JSON.stringify(frag)}`,
      `output: ${JSON.stringify(output)}`);
  }

  for (const re of tc.mustContainRe || []) {
    check(re.test(output), `retains substance: ${re}`, `output: ${JSON.stringify(output)}`);
  }

  for (const frag of tc.mustNotContain || []) {
    check(!output.includes(frag), `no debris: ${JSON.stringify(frag)}`,
      `output: ${JSON.stringify(output)}`);
  }

  // No removal-list entry may survive outside protected segments.
  const leaked = survivingEntries(output);
  check(leaked.length === 0, 'no removal-list entry survives in prose',
    leaked.length ? `leaked: ${JSON.stringify(leaked.slice(0, 8))}` : '');

  // Cosmetic debris gates.
  check(!/\s'(s|t|re|ll|d|m|ve)\b/.test(output), 'no orphaned contraction suffix',
    `output: ${JSON.stringify(output)}`);
  check(!/^[,;]/.test(output.trim()), 'no leading comma');

  // Double spaces are legitimate inside protected content (code indentation),
  // so this only inspects the unprotected prose.
  // Checked per line: a blank line is legitimate paragraph structure, and
  // joining lines with a space would read as a double space.
  const prose = protectSensitiveSegments(output).protected;
  const doubled = prose.split('\n').filter(l => /  /.test(l));
  check(doubled.length === 0, 'no double spaces in prose',
    doubled.length ? `lines: ${JSON.stringify(doubled)}` : '');
  check(!/,\s*$/.test(output.trim()), 'no trailing comma',
    `output: ${JSON.stringify(output)}`);

  console.log(`  in:  ${JSON.stringify(tc.input.slice(0, 110))}${tc.input.length > 110 ? '…' : ''}`);
  console.log(`  out: ${JSON.stringify(output)}`);
  console.log('');

  rows.push({ name: tc.name, inTok, outTok, saved: inTok - outTok, pct });
}

// ── Token table ──────────────────────────────────────────────────────────────

const nameW = Math.max(...rows.map(r => r.name.length), 4);
const line = `+${'-'.repeat(nameW + 2)}+-------+-------+-------+-------+`;

console.log(line);
console.log(`| ${'Case'.padEnd(nameW)} | ${'in'.padStart(5)} | ${'out'.padStart(5)} | ${'saved'.padStart(5)} | ${'%'.padStart(5)} |`);
console.log(line);
for (const r of rows) {
  console.log(
    `| ${r.name.padEnd(nameW)} | ${String(r.inTok).padStart(5)} | ${String(r.outTok).padStart(5)} | ` +
    `${String(r.saved).padStart(5)} | ${(r.pct + '%').padStart(5)} |`
  );
}
console.log(line);

const totIn = rows.reduce((a, r) => a + r.inTok, 0);
const totOut = rows.reduce((a, r) => a + r.outTok, 0);
console.log(`  totals: ${totIn} → ${totOut} tokens (${Math.round(((totIn - totOut) / totIn) * 100)}% reduction)\n`);

// ── List sanity ──────────────────────────────────────────────────────────────

console.log(`  removal lists: ${REMOVAL_PHRASES.length} phrases + ${REMOVAL_WORDS.length} words ` +
  `= ${REMOVAL_PHRASES.length + REMOVAL_WORDS.length} entries`);

const NEGATIONS = ['not', 'no', 'never', 'none', 'only', 'except', 'without',
  "don't", "won't", "can't", "isn't", "doesn't", 'cannot', 'nor', 'neither'];
const badEntries = REMOVAL_WORDS.filter(w => NEGATIONS.includes(w));
check(badEntries.length === 0, 'no standalone negation on REMOVAL_WORDS',
  badEntries.length ? JSON.stringify(badEntries) : '');

console.log('');

// ── "the" is always removed from prose ───────────────────────────────────────
// Including prose inside table cells and brackets. Code, URLs and quotes keep it.

for (const [input, want] of [
  ['Fix the bug in the parser', 'Fix bug in parser'],
  ['Check THE report. The end matters', 'Check report. End matters'],
  ['| Step | Pass |\n|---|---|\n| Click the button | The box holds the prompt |',
    '| Step | Pass |\n|---|---|\n| Click button | Box holds prompt |'],
  ['Summarize [the main points] first', 'Summarize [main points] first'],
  ['Run `the command` at https://example.com/the/page', 'Run `the command` at https://example.com/the/page'],
  ['Translate "the big idea" into Spanish', 'Translate "the big idea" into Spanish'],
  ['Do not delete the tests except the old ones', 'Do not delete tests except old ones'],
  ['Compare theme and other bathe options', 'Compare theme other bathe options'],
]) {
  const got = optimizePrompt(input);
  check(got === want, `"the" removed: ${JSON.stringify(input.slice(0, 40))}`, `got: ${JSON.stringify(got)}`);
}

// ── Protected text inside protected text comes back whole ────────────────────
// A number in a quote, strings in JSON, code in a table: these used to come out as "§P0§".

for (const kept of [
  '"wait 5 minutes"',
  '{"name": "Sam Lee", "age": 12}',
  '["a", "b", 3]',
  '{"site": "https://example.com/the/page?v=2", "tags": ["x", "y 10 MB"]}',
  '| Load `extension/` | wait 5 minutes |',
  '```json\n{"a": "b 1"}\n```',
]) {
  const got = optimizePrompt(`Explain this:\n${kept}\nto my teacher`);
  check(got.includes(kept) && !got.includes('§'), `comes back whole: ${JSON.stringify(kept)}`, `got: ${JSON.stringify(got)}`);
}

// ── Words that carry meaning stay; a thank-you goes only as a whole sentence ─

for (const [input, want] of [
  ['Should I learn Python or Java?', 'Should learn Python or Java?'],
  ['Write it like a pirate', 'Write like pirate'],
  ['We basically want to see the museums', 'Want to see museums'],
  ['Email to my teacher about the science project', 'Email to teacher about science project'],
  ['write a short thank you note to the coach', 'Write short thank you note to coach'],
  ['Look at the chart. Thank you so much in advance!', 'Look at chart.'],
  ['Fix this. Thanks a lot!', 'Fix this.'],
  ['Thanks, now fix the login page', 'Fix login page'],
]) {
  const got = optimizePrompt(input);
  check(got === want, `meaning kept: ${JSON.stringify(input.slice(0, 40))}`, `got: ${JSON.stringify(got)}`);
}

// ── Counts: opt-in, numbers only, once per prompt, retried ───────────────────
// Loads the scripts the way the service worker does, with stubbed chrome.* and fetch.
// Every event is also run through the real server validator.

async function analyticsChecks() {
  const { validateEvent } = require('../../functions/validate');
  const read = (f) => fs.readFileSync(path.join(LIB, f), 'utf8');
  const area = (store) => ({
    get: async (k) => Object.fromEntries([].concat(k).filter((x) => x in store).map((x) => [x, structuredClone(store[x])])),
    set: async (o) => { Object.assign(store, structuredClone(o)); },
    remove: async (k) => { for (const x of [].concat(k)) delete store[x]; },
  });
  const store = { ecoPromptAnalyticsConsent: true, ecoPromptLocalOptimizationEvents: [{ tokensSaved: 7 }, { tokensSaved: 5 }] };
  const session = {}, alarms = [];
  let sent = [], status = 200;
  const sb = {
    console, crypto: require('crypto').webcrypto, TextEncoder, AbortSignal,
    fetch: async (_u, o) => {
      if (status === 0) throw new Error('offline');
      if (status === 200) sent.push(JSON.parse(o.body));
      return { status };
    },
    chrome: {
      runtime: { getManifest: () => ({ version: '10.3.0' }), sendMessage: (m) => { messages.push(m); return sb.ecoTrackUse(m.input); } },
      alarms: { create: (n) => alarms.push(n) },
      storage: { local: area(store), session: area(session) },
    },
  };
  const messages = [];
  sb.window = sb;
  vm.createContext(sb);
  for (const f of ['token-counter.js', 'consent.js', 'analytics-tracker.js', 'record-use.js']) vm.runInContext(read(f), sb, { filename: f });

  let n = 0;
  const use = (extra = {}) => sb.ecoRecordUse({ original: `please help me with thing ${n++}`, optimized: `help me with ${n}`, source: 'app', outcome: 'optimized', ...extra });

  await use();
  check(sent.length === 0 && !store.ecoPromptShareQueue, 'counts: nothing is sent or queued before the user chooses');
  check(!store.ecoPromptAnonymousUserId, 'counts: no ID is made before the user chooses');
  check(store.ecoPromptTotals.prompts === 3 && store.ecoPromptTotals.tokensSaved > 12, 'counts: the running total includes the old list');
  check(!('ecoPromptLocalOptimizationEvents' in store), 'counts: the old list is gone');
  store.ecoPromptShareCounts = true; // a yes to the 10.2.0 question, which did not cover the widget
  await use();
  check(sent.length === 0, 'counts: a yes to an older question is not enough');
  await sb.ecoSetShareChoice(false);
  await use();
  check(sent.length === 0, 'counts: nothing is sent when sharing is off');
  await sb.ecoSetShareChoice(true);

  await use({ original: 'please help me with SECRETWORD', optimized: 'help me with SECRETWORD' });
  check(sent.length === 1, 'counts: sent after a yes');
  check(!JSON.stringify([sent, messages, store, session]).includes('SECRETWORD'), 'counts: prompt text is never sent, passed on or stored');
  await use({ original: 'please help me with SECRETWORD', optimized: 'help me with SECRETWORD', source: 'widget', outcome: 'inserted' });
  check(sent.length === 1, 'counts: the same prompt counts once, wherever it is used');

  sent = [];
  for (const outcome of ['inserted', 'copied']) await use({ source: 'widget', outcome });
  await use();
  check(JSON.stringify(sent.map((e) => [e.source, e.action, e.insertOutcome ?? null])) === JSON.stringify([
    ['widget', 'insert', 'inserted'], ['widget', 'insert', 'copied'], ['prompt-generator-widget', 'optimize', null]]), 'counts: labels for the widget and the page');
  for (const e of sent) {
    const v = validateEvent(e);
    check(v.ok, 'counts: the server accepts the event', v.error);
    check(Object.keys(e).every((k) => k in v.event), 'counts: no field the server does not know');
    check(e.platform === 'EcoPrompt' && e.counterVersion === 2, 'counts: platform and counter version');
  }

  sent = []; status = 0;
  await use(); await use();
  check(store.ecoPromptShareQueue.length === 2 && alarms.includes('ecoShareRetry'), 'counts: kept for later when offline');
  status = 200;
  await vm.runInContext('ecoRetrySend()', sb);
  check(sent.length === 2 && store.ecoPromptShareQueue.length === 0, 'counts: sent on retry');
  status = 400; await use();
  check(store.ecoPromptShareQueue.length === 0, 'counts: an event the server refuses is dropped');
  status = 0; await use();
  await vm.runInContext('ecoDropQueue()', sb);
  check(!store.ecoPromptShareQueue, 'counts: turning sharing off forgets what was waiting');
  status = 200;

  const stats = vm.runInContext('getTokenStats', sb);
  const cases = {
    emoji: ['Hey 😀 can you please make this sound nicer 🙏 thanks!!!', 'Make this nicer 🙏'],
    long: ['Please kindly explain this thing. '.repeat(300).slice(0, 10000), 'Explain this thing. '.repeat(300).slice(0, 4000)],
    words: ['a b c d e f g h i j k l m n o p q r s t', 'a b c d e'],
  };
  for (const [name, [original, optimized]] of Object.entries(cases)) {
    sent = [];
    await use({ original, optimized });
    const want = stats(original, optimized);
    check(sent[0]?.originalTokens === want.original && sent[0].optimizedTokens === want.optimized && sent[0].tokensSaved === want.saved, `counts(${name}): same tokens as the screen`);
    check(want.original === Math.ceil(original.length / 4), `counts(${name}): ceil(chars/4)`);
  }
  check(stats('', '').original === 0 && stats('', '').saved === 0, 'empty text counts 0');

  // No script may switch sharing on by itself, or log anything.
  for (const dir of ['app', 'widget', 'content', 'background', 'lib']) {
    for (const f of fs.readdirSync(path.join(LIB, '..', dir)).filter((x) => x.endsWith('.js'))) {
      const src = fs.readFileSync(path.join(LIB, '..', dir, f), 'utf8');
      if (f !== 'consent.js') check(!/ecoPromptShareCounts|ecoSetShareChoice\(true/.test(src), `${dir}/${f}: does not touch the sharing choice`);
      check(!/console\.\w+\(/.test(src), `${dir}/${f}: logs nothing`);
    }
  }
}

analyticsChecks().then(() => {
  // ── Verdict ──────────────────────────────────────────────────────────────────

  if (failures) {
    console.error(`FAILED — ${failures} of ${checks} assertions failed\n`);
    process.exit(1);
  }
  console.log(`PASSED — all ${checks} assertions passed\n`);
}).catch((e) => { console.error(e); process.exit(1); });
