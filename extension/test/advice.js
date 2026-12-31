// extension/test/advice.js   Run: node extension/test/advice.js
// Answers without AI, the prompt hints, reading the thinking mode, and what counts as saved.
'use strict';
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const sb = { window: {} };
vm.createContext(sb);
for (const f of ['light-tip', 'local-answer', 'task-check', 'water-saved', 'advice', 'whats-new', 'thinking-mode', 'prompt-rules-db', 'token-counter', 'prompt-optimizer']) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'lib', `${f}.js`), 'utf8'), sb);
}
const { EcoLocalAnswer: L, EcoTaskCheck: T, EcoWater: W, EcoAdvice: A, EcoThinkingMode: M, EcoPromptOptimizer: O } = sb.window;
let n = 0;
const eq = (a, b, m) => { assert.equal(a, b, m); n++; };

for (const [q, a] of Object.entries({
  'What is 12 * 7?': '84', 'what’s 12 x 7': '84', '3 + 4 * 2 =': '11', 'calculate (3 + 4) * 2': '14', 'What is 2^10?': '1,024',
  'What is 15% of 80?': '12', 'what is 1,250 plus 750?': '2,000', 'What is 10 divided by 4': '2.5', 'what is 10 / 3': 'about 3.3333',
  'Could you please calculate 9 squared': '81', 'What is -5 + 3?': '-2', 'calculate 24/7': 'about 3.4286', 'what is 2 - 3 - 4': '-5',
  'What is 0.1 + 0.2?': '0.3', 'What is -2^2?': '-4', 'what is 2^3^2': '512',
  'convert 5 miles to km': 'about 8.0467 kilometers', 'What is 10 kg in pounds?': 'about 22.0462 pounds', '100 F to C': 'about 37.7778°C',
  'what is -40 c in f': '-40°F', 'How many feet are in a mile?': '5,280 feet', 'How many ounces are in a cup?': '8 fluid ounces',
  'how many cm in 6 feet': '182.88 centimeters', 'how many seconds are there in 2 days?': '172,800 seconds', '60 mph to km/h': 'about 96.5606 km/h',
})) eq(L.answer(q), a, q);
for (const q of ['What is 24/7?', 'What is 9/11?', '555-1234', '12/25/2026', 'What is 1,2,3 + 4?', 'What is 5 / 0?', 'What is 7?', 'Solve x + 5 = 9',
  'convert 5 kg to miles', 'What is the capital of France?', '12 * 9 is what kind of problem?', 'How many people live in Ohio?', 'How many days are in a month?',
  'What is 5 dollars in euros?', 'convert 10 km to km', 'explain 2 + 2', 'What is C + + ?', 'What is 99999999999 * 99999999999?', '', null, 'iphone 12 + 13', 'what is (2 + 3', 'What is 3 + 4 in roman numerals?',
  'convert -5 miles to km', 'calculate 5 + alert(1)']) eq(L.answer(q), '', `should not answer: ${q}`);

for (const q of ['Make a video of a cat surfing', 'Generate a 10 second animation of rain', 'Create 20 images of dragons', 'Build me an entire app for tracking plants',
  'Refactor the whole codebase', 'Do deep research on solar panels']) { assert.ok(T.bigJob(q), q); n++; }
for (const q of ['Write a script for a video about cats', 'Make a list of video ideas', 'What is a video codec?', 'Make a picture of a cat', 'Write a function', 'Give me 10 ideas', 'Read the full article']) eq(T.bigJob(q), '', q);

for (const [q, part] of Object.entries({ 'Write an essay about Rome': 'length', 'Summarize this: The Romans built roads': 'length', 'Translate this: good morning': 'which language',
  'Write a function that sorts a list': 'programming language' })) { assert.ok(T.missing(q).includes(part), q); n++; }
for (const q of ['Write a 300 word essay about Rome', 'Write a short story', 'Translate good morning to Spanish', 'Translate this into Brazilian Portuguese: hi', 'Write a Python function that sorts',
  'Write a script for a video', 'What is an essay?', 'Summarize this in three bullet points: x', 'Why is the sky blue?']) eq(T.missing(q), '', q);

// The order: an answer, then a big job, then thinking, then a missing detail.
eq(A.advise('What is 12 * 7?').kind, 'local');
eq(A.advise('What is the capital of Peru?').kind, 'thinking');
assert.ok(A.advise('What is the capital of Peru?').button);
assert.ok(A.advise('What is the capital of Peru?', 'on').watch);
eq(A.advise('What is the capital of Peru?', 'off'), null);
eq(A.advise('Write an essay about Rome').kind, 'missing');
eq(A.advise('Why is the sky blue?'), null);

const c = (label, pressed = null) => ({ label, pressed });
const mode = (host, ...controls) => M.read(host, controls);
eq(mode('chatgpt.com', c('Thinking')), 'on');
eq(mode('chatgpt.com', c('Extra High')), 'on');
eq(mode('chatgpt.com', c('Instant')), 'off');
eq(mode('chatgpt.com', c('Think', true)), 'on');
eq(mode('chatgpt.com', c('Think', false)), 'off');
eq(mode('chatgpt.com', c('Think')), 'unknown');
eq(mode('chatgpt.com', c('Turn on thinking'), c('Send')), 'unknown');
eq(mode('claude.ai', c('Opus 5.6 Extended')), 'on');
eq(mode('claude.ai', c('Sonnet 5.6')), 'unknown');
eq(mode('claude.ai', c('High')), 'unknown');
eq(mode('gemini.google.com', c('Fast')), 'off');
eq(mode('chat.deepseek.com', c('DeepThink', true)), 'on');
eq(mode('example.com', c('Thinking')), 'unknown');
eq(mode('notchatgpt.com', c('Thinking')), 'unknown');

// Water: the same liters per kWh as the optimizer, and nothing is shown below 1 mL.
const s = O.calculateSavings('a '.repeat(400), 'a');
assert.ok(Math.abs(s.waterSavedLiters * 1000 - s.energySavedWh * W.ML_PER_WH) < 1e-9); n++;
eq(W.summary({}), null);
eq(W.summary({ trim: 0.0003 * 20, short: W.WH.short }), null);
eq(W.summary({ local: W.WH.local }), null);
eq(W.summary({ local: 2 * W.WH.local }).headline, 'You saved about 1.2 mL of water this session');
const one = W.summary({ thinking: W.WH.thinking, trim: 0.001 });
eq(one.headline, 'You saved about 7.8 mL of water this session');
eq(one.detail, 'Estimate. Mostly from turning thinking off.');
assert.ok(one.badge.length <= 4); n++;
console.log(`PASSED — advice, answers without AI, thinking mode and water saved: ${n} checks\n`);
