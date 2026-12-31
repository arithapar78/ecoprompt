// extension/test/typo-skip.js
// After changing TYPO_WORDS: prints the slips that are real words in the lists you give it
// and are not in TYPO_SKIP yet. Add them there, or the optimizer will "correct" real words.
//   node extension/test/typo-skip.js english.txt names.txt …     (one word per line)
// The current TYPO_SKIP was built from 275,000 English words, 1.4 million first and last
// names, common software names, and the frequent words of 26 other languages.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const lib = (f) => fs.readFileSync(path.join(__dirname, '..', 'lib', f), 'utf8');
const sb = { window: {} };
vm.createContext(sb);
vm.runInContext(['prompt-rules-db.js', 'token-counter.js', 'prompt-optimizer.js'].map(lib).join('\n;\n')
  + '\n;window.map = getTypoMap(); window.pairs = words(TYPO_PAIRS);', sb);

const real = new Set(process.argv.slice(2).flatMap((f) => fs.readFileSync(f, 'utf8').toLowerCase().split(/\s+/)));
if (!real.size) { console.error('Give at least one word list, one word per line.'); process.exit(1); }
const byHand = new Set([...sb.window.pairs].map((p) => p.split(':')[0]));
const clash = [...sb.window.map.keys()].filter((slip) => real.has(slip) && !byHand.has(slip));
console.log(clash.length ? clash.join(' ') : `No clashes in ${sb.window.map.size} misspellings.`);
