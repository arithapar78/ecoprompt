// extension/test/light-tip.js   Run: node extension/test/light-tip.js
'use strict';
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const sb = { window: {} };
vm.createContext(sb);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'lib', 'light-tip.js'), 'utf8'), sb);
const { tip, TIP, show } = sb.window.EcoLightTip;

const SHOW = [
  'What is the capital of Australia?', 'what’s the tallest mountain in the world', 'Who wrote Pride and Prejudice?',
  'Hi there! Could you please tell me what the boiling point of water is?', 'When did World War 2 end?',
  'How many ounces are in a cup?', 'How do you spell necessary?', 'Translate good morning to Spanish',
  'Proofread this: I goes to school', 'Where is the Eiffel Tower?', 'Define photosynthesis', 'Fix my grammar: he go home', 'How many people live in Ohio?',
];
const HIDE = [
  // thinking, planning, current facts
  'Why is the sky blue?', 'What is the best laptop for college?', 'What should I name my dog?', 'Compare Rome and Athens',
  'What is the probability of rolling two sixes?', 'What is the latest news on the election?', 'How do I start a business?',
  'What are the effects of inflation?', 'Write a poem about the sea', 'Plan a 5 day trip to Japan', 'What is wrong with my argument?',
  // a mistake could hurt someone
  'How much ibuprofen can I take?', 'What is the dose of Tylenol for a child?', 'What are the symptoms of a stroke?',
  'Is it legal to record a call?', 'What is the tax on a gift?', 'What does chest pain mean?', 'What is made when bleach meets vinegar?',
  'How long can I leave chicken out of the fridge?', 'What is my landlord allowed to do?', 'What is going on with my marriage?',
  // code, long, several questions, empty, other languages
  'What does this function return?', 'What is `x => x + 1`?', `What is ${'a very '.repeat(12)}long question?`,
  'What is a cat? What is a dog?', 'What is this?\nline two', '', '   ', null, '¿Cuál es la capital de Perú?', 'fix it',
];
for (const p of SHOW) assert.equal(tip(p), TIP, `should show: ${p}`);
for (const p of HIDE) assert.equal(tip(p), '', `should hide: ${p}`);
const el = {};
show(el, SHOW[0]); assert.deepEqual(el, { textContent: TIP, hidden: false });
show(el, HIDE[0]); assert.deepEqual(el, { textContent: '', hidden: true });
console.log(`PASSED — lighter model tip: ${SHOW.length} shown, ${HIDE.length} hidden\n`);
