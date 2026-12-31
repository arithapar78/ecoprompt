// extension/test/short-answers.js   Run: node extension/test/short-answers.js
'use strict';
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const sb = { window: {}, console };
vm.createContext(sb);
for (const f of ['prompt-rules-db', 'token-counter', 'prompt-optimizer', 'prompt-generator', 'light-tip', 'short-answers']) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'lib', `${f}.js`), 'utf8'), sb);
}
const { EcoShortAnswers: S, EcoPromptOptimizer: O } = sb.window;

const ADD = [
  'What is the capital of Australia?', 'Why is the sky blue', 'How do I remove a red wine stain from a shirt?',
  'Can you please explain how vaccines work?', 'What is the difference between a virus and bacteria?',
  'Which is better for my back, a firm or soft mattress?', 'How often should I water my cactus?',
];
const SKIP = {
  'already asks for a short': ['Briefly, what is inflation?', 'What is the tallest mountain? One word answer.', 'Give me the TL;DR of this'],
  code: ['Why does my Python script crash?', 'What is wrong with this?\n```\nx = 1\n```', 'How do I center a div in CSS?'],
  writing: ['Write a poem about the sea', 'What should I say in an email to my teacher?', 'Translate this to French: the cat', 'Draw a picture of a fox'],
  detail: ['Explain in detail how the heart works', 'What is gravity? Use 300 words', 'How do I bake bread, step by step?', 'What is the history of Rome? Two paragraphs'],
  English: ['¿Cuál es la capital de Australia?', 'Was ist die Hauptstadt von Australien', 'Quelle est la capitale', '澳大利亚的首都是哪里？', '12 * 9'],
  empty: ['', '   '],
};
let n = 0;
for (const p of ADD) {
  const base = O.optimizePrompt(p);
  const r = S.apply(p, base, 'always');
  assert.ok(r.text.startsWith(base) && r.text.endsWith(S.LINE), `should add: ${p}`);
  assert.ok(!r.text.includes('\n'), `stays on one line: ${p}`);
  assert.equal(O.optimizePrompt(p), base); // the optimizer itself never adds it
  assert.ok(!base.includes(S.LINE));
  n++;
}
for (const [why, prompts] of Object.entries(SKIP)) for (const p of prompts) {
  assert.ok(S.skipReason(p).includes(why), `"${p}": expected "${why}", got "${S.skipReason(p)}"`);
  const base = O.optimizePrompt(p);
  assert.equal(S.apply(p, base, 'always').text, base);
  n++;
}
for (const p of [...ADD, ...Object.values(SKIP).flat()]) assert.deepEqual({ ...S.apply(p, 'x', 'never') }, { text: 'x', note: '', added: false });
// The default adds it to clearly simple questions only, and says nothing about the others.
assert.equal(S.apply(ADD[0], 'x', 'simple').added, true);
for (const p of [ADD[3], ADD[5], SKIP.code[0], SKIP.English[0]]) assert.deepEqual({ ...S.apply(p, 'x', 'simple') }, { text: 'x', note: '', added: false });
assert.deepEqual([true, false, undefined, 'always', 'bad'].map(S.mode), ['always', 'never', 'simple', 'always', 'simple']);
// The line never glues itself onto an address, and long prompts get their own paragraph.
assert.equal(S.apply('What is this about?', 'What this about https://a.com/x', 'always').text, `What this about https://a.com/x\n\n${S.LINE}`);
assert.equal(S.apply('What is this about?', '1. a\n2. b', 'always').text, `1. a\n2. b\n\n${S.LINE}`);
console.log(`PASSED — short answers: ${n} prompts\n`);
