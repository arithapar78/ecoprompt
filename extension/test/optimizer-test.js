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
const { optimizePrompt, protectSensitiveSegments, findTypos } = sandbox.window.EcoPromptOptimizer;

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
    mustContainRe: [/doesn'?t|does not|needn't/i],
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
    mustContainRe: [/\bnot\b|n't\b/i, /\bnever\b/i, /\bOnly\b/i],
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
  ['Do not delete the tests except the old ones', "Don't delete tests except old ones"],
  ['Compare theme and other bathe options', 'Compare theme + other bathe options'],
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
  ['We basically want to see the museums', 'Want see museums'],
  ['Email to my teacher about the science project', 'Email teacher about science project'],
  ['write a short thank you note to the coach', 'Write short thank you note coach'],
  ['Look at the chart. Thank you so much in advance!', 'Look at chart.'],
  ['Fix this. Thanks a lot!', 'Fix this.'],
  ['Thanks, now fix the login page', 'Fix login page'],
]) {
  const got = optimizePrompt(input);
  check(got === want, `meaning kept: ${JSON.stringify(input.slice(0, 40))}`, `got: ${JSON.stringify(got)}`);
}

// ── Shorter wording, symbols, steps, spelling ────────────────────────────────

const PAIRS = [
  // symbols and numbers
  ['The two plans are not the same thing', '2 plans ≠'],
  ['A is not the same as B', 'A ≠ B'],
  ['Cut it by 20% if not more', 'Cut by 20%+'],
  ['Use at least 5 sources but no more than ten', 'Use ≥5 sources but ≤10'],
  ['Pick a number between 5 and 10', 'Pick number 5-10'],
  ['There will be approximately 15 kids', 'There will be ~15 kids'],
  ['Run it twice a day', 'Run twice/day'],
  ['Enable two-factor login', 'Enable two-factor login'],
  // and, for, is
  ['Compare cats and dogs', 'Compare cats + dogs'],
  ['Summarize the text and list the risks', 'Summarize text, list risks'],
  ['The server is slow', 'Server slow'],
  ['What is the capital of France?', 'What capital of France?'],
  ['Write a slogan for the shop', 'Write slogan shop'],
  ['Write a riddle for children', 'Write riddle children'],
  ['Write a for loop and look for the bug', 'Write for loop + find bug'],
  ['The difference between x and y', 'Difference between x and y'],
  ['Plan games for 12 kids. Spend $20. Thanks so much!', 'Plan games 12 kids. Spend $20.'],
  // meaning that must not flip
  ['Please do not write any code, just explain the idea', "Don't write any code, explain idea"],
  ['I am a nurse, please explain insulin', 'Nurse, explain insulin'],
  ["Write a menu that doesn't include nuts", "Write menu that doesn't include nuts"],
  ['The food was not good', 'Food was not good'],
  ['Name the most important part', 'Name top part'],
  // An adjective with no noun after it is the point of the question
  ['Why is sleep important?', 'Why sleep important?'],
  ['Explain why it is actually so important for life on earth', 'Explain why important life on earth'],
  ['Is coffee good for you?', 'Coffee good you?'],
  ['What foods are good for your heart?', 'What foods good heart?'],
  ['Why is the liver vital to humans?', 'Why liver vital humans?'],
  ['Is this safe and effective for dogs?', 'This safe + effective dogs?'],
  ['What makes the design unique compared to others?', 'What makes design unique vs others?'],
  ['Which is better, a creative job or a stable one?', 'Which better, creative job or stable one?'],
  // … but padding before a noun still goes
  ['Write a professional email to my boss', 'Write email boss'],
  ['Create an engaging, creative story for kids', 'Create story kids'],
  ['Give me a detailed and comprehensive summary of the important events', 'Give summary events'],
  ['What is the area of the triangle?', 'What area of triangle?'],
  ['Put it in the upper right corner', 'Put in upper right corner'],
  ['Explain real estate prices', 'Explain real estate prices'],
  ['The primary key is missing', 'Primary key missing'],
  ['The pump starts but there is no pressure', 'Pump starts but no pressure'],
  ['Loop over (i, j) in array A', 'Loop over (i, j) in array A'],
  // "to" goes everywhere, and what it meant stays (Ari, 2026-12-28)
  ['Send an email to Ana to remind her', 'Send email Ana remind her'],
  ['Pick 5 to 10 names', 'Pick 5-10 names'],
  ['A budget of $20 to $50', 'Budget of $20-$50'],
  ['Translate English to French', 'Translate English → French'],
  ['Reduce the price from $50 to $30', 'Reduce price from $50 → $30'],
  ['Increase the limit from 10 to 20', 'Increase limit from 10 → 20'],
  ['Prices fell from 50 to 30', 'Prices fell from 50 → 30'],
  ['Move files from folder A to folder B', 'Move files from folder A → folder B'],
  ['Increase to 20 from 10', 'Increase → 20 from 10'],
  ['Raise the price to $20', 'Raise price → $20'],
  ['Cut the essay to 5 to 10 lines', 'Cut essay → 5-10 lines'],
  ['Pick a number from 5 to 10', 'Pick number 5-10'],
  ['Cut 5 to 10 slides', 'Cut 5-10 slides'],
  ['Use data from the sales report to answer', 'Use data from sales report answer'],
  ['Move the meeting to Friday', 'Move meeting Friday'],
  ['Convert the PDF to Word', 'Convert PDF → Word'],
  ['Change the title to make it shorter', 'Change title make shorter'],
  ['I sat next to the bank', 'Sat beside bank'],
  ['Try not to mention the price', 'Try not mention price'],
  ['I need someone to talk to.', 'Someone talk to.'],
  ['Write a to-do list', 'Write to-do list'],
  ['Which is better, tea or coffee?', 'Which better, tea or coffee?'],
  ['Plan a party for my daughter, she is turning seven', 'Plan party daughter, she turning 7'],
  ['Explain what it is.', 'Explain what is.'],
  ['For each city, name one park', 'Each city, name one park'],
  ['Include the photos as well.', 'Include photos.'],
  ['This tool can be used to create charts', 'This tool create charts'],
  // steps
  ['First, read the file. Then list the risks. Finally, suggest a fix.', '1. Read file\n2. List risks\n3. Suggest fix'],
  ['I want you to first summarize the article, then translate it into Spanish', '1. Summarize article\n2. Translate into Spanish'],
  ['Mix the flour, and then add the milk', '1. Mix flour\n2. Add milk'],
  ['If the build fails, then retry it', 'If build fails, then retry'],
  ['Give the first name, last name and city', 'Give first name, last name + city'],
  // spelling
  ['Explian teh diffrence for my freind', 'Explain difference friend'],
  ['Plese summarise this pargraph', 'Summarise this paragraph'],
  ['Ask Seperate Smith about Jhon', 'Ask Seperate Smith about Jhon'],
  ['Is it spelled recieve or receive?', 'Spelled recieve or receive?'],
  ['Rename `recieve_data` and recieve_data', 'Rename `recieve_data` and recieve_data'],
  // code nobody fenced
  ['Fix this:\nfor i in range(10):\n    print(i)\nIt is the wrong output', 'Fix this\nfor i in range(10):\n    print(i)\nwrong output'],
];
for (const [input, want] of PAIRS) {
  const got = optimizePrompt(input);
  check(got === want, `wording: ${JSON.stringify(input.slice(0, 50))}`, `got: ${JSON.stringify(got)}`);
}
check(JSON.stringify(findTypos('Recieve teh `teh` file')) === '[["Recieve","receive"],["teh","the"]]', 'findTypos lists what was fixed, outside code');

// Every swap and every wrapper on its own: no crash, no stray placeholder, no lost negation.
{
  const { SWAP_PHRASES, WRAPPERS } = vm.runInContext('({ SWAP_PHRASES, WRAPPERS })', sandbox);
  const NEG = /\b(?:not|no|never|none|nobody|without|unable|except|excluding|unless|lack|absence|exception|exceed\w*|is different|are different|differs?|leave out|leaving out|notwithstanding|opposed|rather|instead|lieu|alternative)\b|n't\b/i;
  const KEEPS = /\b(?:not|no|never|none|nobody|without|except|unless|omit|only|because|although|max)\b|n't\b|≠|≤|≥/i;
  let n = 0;
  for (const line of SWAP_PHRASES.split('\n').filter((l) => l.includes(' >') && !/^\s*\/\//.test(l))) {
    for (const from of line.slice(0, line.indexOf(' >')).split('|').map((x) => x.trim())) {
      n++;
      const got = optimizePrompt(`Zebras ${from} giraffes`);
      check(/^Zebras.*giraffes$/s.test(got) && !/[§\u0000-\u0008]/.test(got), `swap leaves the rest alone: ${from}`, got);
      if (NEG.test(from) && !/forget|or not$|would you rather|not too distant/.test(from)) check(KEEPS.test(got), `swap keeps the negation: ${from}`, got);
    }
  }
  check(n > 1000, `swap table is loaded (${n})`);
  for (const [a] of WRAPPERS) for (const w of a.split('|')) check(!NEG.test(w), `no negation in an ask-wrapper: ${w}`);
}

// The point of it all: everyday requests get at least a fifth shorter on average.
{
  const EVERYDAY = [
    'Write a descriptive paragraph about a bustling marketplace, incorporating sensory details such as smells, sounds, and visual elements to create an immersive experience for the reader.',
    'I need to write a cover letter for a marketing job and I am not sure where to start. Can you give me a simple structure and an example of the first paragraph?',
    'My laptop is running very slowly and the fan is always on. What are some of the things I should check first, and how do I check them on Windows 11?',
    'Explain the difference between a virus and a bacteria for a middle school science class, and include two examples of each.',
    'Create a weekly meal plan for two adults and one child. We do not eat pork, and dinners should take less than 30 minutes to make.',
    'Can you look at this paragraph and tell me if the argument makes sense? I think the second sentence is too long, but I do not want to lose the main point.',
    'Write a Python function that takes a list of numbers and returns the three largest values without using the sort function.',
    'I am planning a trip to Japan in April with my parents, who are in their seventies. Suggest a ten day route that does not involve too much walking.',
    'Summarize the attached meeting notes, then list the action items with the name of the person who is responsible for each one.',
    'Give me five ideas for a birthday present for a friend who likes gardening and has a small apartment. The budget is around $40.',
  ];
  const cut = EVERYDAY.map((p) => 1 - countTokens(optimizePrompt(p)) / countTokens(p));
  const avg = cut.reduce((a, b) => a + b, 0) / cut.length;
  console.log(`  everyday requests: ${(avg * 100).toFixed(1)}% shorter on average\n`);
  check(avg >= 0.2, 'everyday requests are at least 20% shorter on average', cut.map((c) => c.toFixed(2)).join(' '));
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
      runtime: { getManifest: () => ({ version: '10.3.2' }), sendMessage: (m) => { messages.push(m); return sb.ecoTrackUse(m.input); } },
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
