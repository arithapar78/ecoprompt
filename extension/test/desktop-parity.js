// extension/test/desktop-parity.js
// The extension and the desktop app must work and look the same. This fails when one is
// changed without the other. Run: node extension/test/desktop-parity.js
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const EXT = path.join(__dirname, '..');
const DESK = path.join(EXT, '..', 'desktop', 'src');
const ext = (f) => fs.readFileSync(path.join(EXT, f), 'utf8');
const desk = (f) => fs.readFileSync(path.join(DESK, f), 'utf8');

let checks = 0, failures = 0;
function check(ok, name, detail = '') {
  checks++;
  if (!ok) { failures++; console.error(`FAIL  ${name}${detail ? `\n      ${detail}` : ''}`); }
}
const squash = (s) => s.replace(/<!--[^]*?-->/g, '').replace(/\s+/g, ' ').trim();

// 1. The optimizer: same files, byte for byte.
for (const f of ['prompt-rules-db.js', 'token-counter.js', 'prompt-optimizer.js', 'prompt-generator.js', 'short-answers.js', 'light-tip.js', 'local-answer.js', 'task-check.js', 'water-saved.js', 'advice.js', 'whats-new.js']) {
  check(ext(`lib/${f}`) === desk(`vendor/optimizer/${f}`), `optimizer file ${f} is identical`, 'commit it, then run `npm run sync:optimizer` in desktop/');
}

// 2. Markup: the optimizer screen and the widget panel.
const between = (s, a, b) => { const i = s.indexOf(a); return i < 0 ? `missing: ${a}` : s.slice(i, s.indexOf(b, i)); };
const optimizer = (s) => squash(between(s, '<div class="panes">', '<!-- ───────── Energy'));
check(optimizer(ext('app/index.html')) === optimizer(desk('index.html')), 'optimizer screen markup is the same');
for (const [name, a, b] of [['About page', '<!-- ───────── About', '<!-- end About'], ['What\'s new window', '<dialog id="whats-new"', '</dialog>'], ['Water saved card', '<section class="card" id="water-card">', '</section>']]) {
  // Links only in the extension: the desktop window cannot open web pages.
  check(squash(between(ext('app/index.html'), a, b).replace(/<\/?a\b[^>]*>/g, '')) === squash(between(desk('index.html'), a, b)), `${name} markup is the same`);
}
const panel = (s) => squash(between(s, '<header class="p-head">', '</section>')).replace(/src="[^"]*logo\.svg"/, 'src="logo.svg"');
check(panel(ext('widget/widget.html')) === panel(desk('widget.html')), 'widget panel markup is the same');
check(squash(ext('assets/logo.svg')) === squash(desk('logo.svg')), 'logo.svg is the same');

// 3. Style rules: every shared rule must exist, word for word, on the desktop side.
const rules = (css) => css.replace(/\/\*[^]*?\*\//g, '').split('}').map((r) => squash(r)).filter(Boolean);
const appCss = ext('app/app.css');
const shared = appCss.slice(0, appCss.indexOf('Extension only'));
const deskRules = new Set(rules(desk('styles.css')));
check(shared.length > 5000, 'app.css has a shared part');
for (const r of rules(shared.slice(0, shared.lastIndexOf('/*')))) check(deskRules.has(r), 'app.css rule matches styles.css', r);
const deskWidget = new Set(rules(desk('widget.css').replace(' .orb { transition: none; }', '')));
for (const r of rules(ext('widget/widget.css'))) check(deskWidget.has(r), 'widget.css rule matches the desktop', r);

// 4. Colours: same value for every --eco-* token, light and dark.
function tokens(css, from, to) {
  const part = css.slice(css.indexOf(from), css.indexOf(to, css.indexOf(from)));
  return Object.fromEntries([...part.matchAll(/(--eco-[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
}
const theme = ext('lib/theme.css'), styles = desk('styles.css');
const pairs = {
  light: [tokens(theme, 'body.light {', '\n}'), tokens(styles, '/* Light: "daylight" */', '/* Dark:')],
  dark: [tokens(theme, '\nbody {', '\n}'), tokens(styles, '/* Dark: "forest', '\n}')],
};
for (const [name, [a, b]] of Object.entries(pairs)) {
  check(Object.keys(a).length > 20, `${name} theme has tokens`);
  for (const [k, v] of Object.entries(a)) if (k in b) check(b[k] === v, `${name} ${k}`, `extension ${v}, desktop ${b[k]}`);
  for (const k of Object.keys(b)) if (/#|rgba/.test(b[k])) check(k in a, `${name} ${k} exists in the extension`);
}

// 5. Everyday comparisons: same sentences for the same numbers.
function footprint(src) {
  const sb = { window: {} };
  vm.createContext(sb);
  vm.runInContext(src, sb);
  return sb.window;
}
const ours = footprint(ext('lib/footprint.js')).EcoFootprint;
const theirs = footprint(`${desk('footprint.js').replace(/^export /gm, '')}\nwindow.f = { powerComparison, showSavings };`).f;
const note = (fn, s) => { const b = {}, span = {}, el = { querySelector: (q) => (q === 'b' ? b : span) }; fn(el, s); return JSON.stringify([el.hidden, b, span]); };
for (const n of [0, 0.002, 0.05, 0.5, 1, 3.3, 6, 47, 400]) {
  check(JSON.stringify(ours.powerComparison(n)) === JSON.stringify(theirs.powerComparison(n)), `power sentence for ${n} W`);
  const s = { energySavedWh: n, waterSavedLiters: n * 0.0018 };
  check(note(ours.showSavings, s) === note(theirs.showSavings, s), `savings sentence for ${n} Wh`);
}

if (failures) { console.error(`FAILED — ${failures} of ${checks}\n`); process.exit(1); }
console.log(`PASSED — all ${checks} desktop parity checks\n`);
