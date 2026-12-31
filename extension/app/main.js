// app/main.js
// Tabs, the optimizer, and Settings. Same behaviour and words as desktop/src/main.js.

const TOKEN_DEBOUNCE_MS = 150;
const COPY_FEEDBACK_MS = 1400;
const $ = (id) => document.getElementById(id);

// ── Tabs ─────────────────────────────────────────────────────────────────────

const TABS = ['optimizer', 'energy', 'about', 'settings'];
// Addresses used before 10.3.0, in case someone bookmarked one.
const OLD_TABS = { history: 'energy', accuracy: 'energy' };

function selectTab(name) {
  for (const t of TABS) {
    const on = t === name;
    $(`tab-${t}`).setAttribute('aria-selected', String(on));
    $(`tab-${t}`).tabIndex = on ? 0 : -1;
    $(`view-${t}`).hidden = !on;
  }
  document.querySelector('.content').scrollTop = 0;
  history.replaceState(null, '', `#${name}`);
  if (name === 'energy') { loadAndRender(); showWater(); }
  if (name === 'settings') refreshSettings();
}

function tabFromHash() {
  const name = location.hash.slice(1);
  const tab = OLD_TABS[name] ?? name;
  selectTab(TABS.includes(tab) ? tab : 'optimizer');
}

for (const t of TABS) $(`tab-${t}`).addEventListener('click', () => selectTab(t));
document.querySelector('.topbar').addEventListener('keydown', (e) => {
  const step = { ArrowRight: 1, ArrowLeft: TABS.length - 1 }[e.key];
  const cur = TABS.findIndex((t) => document.activeElement === $(`tab-${t}`));
  if (!step || cur < 0) return;
  const next = TABS[(cur + step) % TABS.length];
  selectTab(next);
  $(`tab-${next}`).focus();
});
window.addEventListener('hashchange', tabFromHash);

$('expand-btn').addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL(`app/index.html${location.hash}`) });
  window.close();
});

// ── Light or dark ────────────────────────────────────────────────────────────

function showTheme() {
  $('theme-btn').title = `Switch to ${EcoTheme.isDark() ? 'light' : 'dark'} mode`;
  $('theme-btn').setAttribute('aria-label', $('theme-btn').title);
  $('theme-auto').checked = EcoTheme.auto();
}
document.addEventListener('eco-theme', showTheme);
showTheme();
$('theme-btn').addEventListener('click', () => EcoTheme.set(EcoTheme.isDark() ? 'light' : 'dark'));
$('theme-auto').addEventListener('change', (e) => {
  EcoTheme.set(e.target.checked ? null : EcoTheme.isDark() ? 'dark' : 'light');
});

// ── Optimizer ────────────────────────────────────────────────────────────────

let lastOptimized = '';   // what is shown and copied, with the short-answer line if it is on
let lastRun = null;       // { original, optimized } from the optimizer alone
let shortAdded = false;   // the short-answer line is in lastOptimized
let debounceId = null;
let copyTimer = null;

$('kbd').textContent = navigator.platform.toUpperCase().includes('MAC') ? '⌘↵' : 'Ctrl+↵';

// Same conversions and rounding as desktop/src/main.js.
function formatSavings(s) {
  const wh = s.energySavedWh;
  return {
    energy: wh < 0.001 ? (wh * 1000).toFixed(4) : wh.toFixed(6),
    unit: wh < 0.001 ? 'mWh' : 'Wh',
    water: (s.waterSavedLiters * 1000).toFixed(6),
    co2: (s.co2SavedGrams * 1000).toFixed(3),
  };
}

$('input').addEventListener('input', () => {
  clearTimeout(debounceId);
  debounceId = setTimeout(() => { $('live-tokens').textContent = countTokens($('input').value); }, TOKEN_DEBOUNCE_MS);
});

// "Spelling fixed: recieve → receive". On screen only; never logged or sent.
function showSpelling(original) {
  const typos = window.EcoPromptOptimizer.findTypos(original);
  const shown = typos.slice(0, 6).map(([from, to]) => `${from} → ${to}`).join(', ');
  $('spelling').textContent = `Spelling fixed: ${shown}${typos.length > 6 ? `, and ${typos.length - 6} more` : ''}`;
  $('spelling').hidden = !typos.length;
}

// The savings and shared counts always use the optimizer's text, without the added line.
function showOutput() {
  if (!lastRun) return;
  const { text, note, added } = EcoShortAnswers.apply(lastRun.original, lastRun.optimized, $('short-toggle').value);
  shortAdded = added;
  lastOptimized = text;
  $('output').textContent = text;
  $('short-note').textContent = note;
  $('short-note').hidden = !note;
}

function onOptimize() {
  const original = $('input').value.trim();
  if (!original) return;
  const { optimized, stats: s } = window.EcoPromptOptimizer.getOptimizationStats(original);
  lastRun = { original, optimized };
  showOutput();
  $('tok-before').textContent = s.originalTokens;
  $('tok-after').textContent = s.optimizedTokens;
  $('tok-saved').textContent = s.tokensSaved;
  $('reduction').textContent = `${s.percentReduction}%`;
  $('trim').style.setProperty('--kept', `${100 - s.percentReduction}%`);
  $('words-removed').textContent = `${s.wordsRemoved} words`;
  const f = formatSavings(s);
  $('energy').textContent = f.energy;
  $('energy-unit').textContent = f.unit;
  $('water').textContent = f.water;
  $('co2').textContent = f.co2;
  EcoFootprint.showSavings($('saved-note'), s);
  showSpelling(original);
  EcoAdvice.show($('advice'), EcoAdvice.advise(original), async (a) => {
    if (a.kind === 'local') { try { await navigator.clipboard.writeText(a.answer); } catch (_) { return false; } }
    await ecoSaveWater(original, { [a.kind]: EcoWater.WH[a.kind] });
  });
  $('result').classList.remove('hidden');
  ecoRecordUse({ original, optimized, source: 'app', outcome: 'optimized' });
  ecoSaveWater(original, { trim: s.energySavedWh });
}
$('optimize').addEventListener('click', onOptimize);
const showShort = async () => { $('short-toggle').value = await ecoGetShortAnswers(); showOutput(); };
$('short-toggle').addEventListener('change', (e) => { showOutput(); ecoSetShortAnswers(e.target.value); });
chrome.storage.onChanged.addListener((c, area) => { if (area === 'local' && c.ecoPromptShortAnswers) showShort(); });
showShort();
window.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !$('view-optimizer').hidden) { e.preventDefault(); onOptimize(); }
});

$('copy').addEventListener('click', async () => {
  if (!lastOptimized) return;
  let ok = true;
  try { await navigator.clipboard.writeText(lastOptimized); } catch (_) { ok = false; }
  if (ok && shortAdded) ecoSaveWater(lastRun.original, { short: EcoWater.WH.short });
  $('copy').textContent = ok ? 'Copied' : 'Could not copy';
  clearTimeout(copyTimer);
  copyTimer = setTimeout(() => { $('copy').textContent = 'Copy'; }, COPY_FEEDBACK_MS);
});

// ── The desktop app: a banner until it is closed, and a card in Settings ─────

const closeDesktopBanner = () => {
  $('desktop-banner').hidden = true;
  chrome.storage.local.set({ ecoPromptDesktopBannerClosed: true });
};
chrome.storage.local.get('ecoPromptDesktopBannerClosed')
  .then((s) => { $('desktop-banner').hidden = s.ecoPromptDesktopBannerClosed === true; });
$('desktop-banner-no').addEventListener('click', closeDesktopBanner);
$('desktop-banner').querySelector('a').addEventListener('click', closeDesktopBanner);

// ── Water saved ──────────────────────────────────────────────────────────────

async function showWater() {
  const { total } = await chrome.runtime.sendMessage({ type: 'GET_WATER' });
  $('water-total').textContent = EcoWater.amount(EcoWater.ml(EcoWater.total(total)));
  $('water-lines').replaceChildren(...EcoWater.lines(total).map(([name, value]) => {
    const li = document.createElement('li');
    for (const t of [name, value]) li.appendChild(document.createElement('span')).textContent = t;
    return li;
  }));
}

// The note from the last AI session, when no web page was open to show it.
async function showWaterNote() {
  const note = (await chrome.storage.session.get('ecoPromptWaterNote')).ecoPromptWaterNote;
  chrome.action.setBadgeText({ text: '' });
  if (!note) return;
  $('water-banner').querySelector('b').textContent = `${note.headline}.`;
  $('water-banner').querySelector('span').textContent = note.detail;
  $('water-banner').hidden = false;
  chrome.storage.session.remove('ecoPromptWaterNote');
}
$('water-banner-ok').addEventListener('click', () => { $('water-banner').hidden = true; });

// ── What's new ───────────────────────────────────────────────────────────────

const news = $('whats-new');
EcoWhatsNew.list($('about-news'));
$('whats-new-open').addEventListener('click', () => EcoWhatsNew.open(news));
$('whats-new-ok').addEventListener('click', () => news.close());
$('whats-new-why').addEventListener('click', () => { news.close(); selectTab('about'); });
async function whatsNew() {
  const s = await chrome.storage.local.get('ecoPromptWhatsNew');
  EcoWhatsNew.once(news, s.ecoPromptWhatsNew ?? 0, (id) => chrome.storage.local.set({ ecoPromptWhatsNew: id }));
}

// ── Settings ─────────────────────────────────────────────────────────────────

$('about-version').textContent = `Version ${chrome.runtime.getManifest().version}`;

async function refreshSettings() {
  const widgetOn = (await chrome.storage.local.get('ecoPromptWidget')).ecoPromptWidget !== false;
  $('widget-toggle').checked = widgetOn;
  $('widget-status').classList.toggle('ok', widgetOn);
  $('widget-status').textContent = widgetOn
    ? 'Ready. The widget appears next to text boxes on pages you open or reload.' : 'Off.';

  $('water-toggle').checked = (await chrome.storage.local.get('ecoPromptWaterNotes')).ecoPromptWaterNotes !== false;
  $('energy-toggle').checked = (await ecoGetEnergyChoice()) === true;

  const share = await ecoGetShareChoice();
  const use = await chrome.runtime.sendMessage({ type: 'GET_USE_STATUS' });
  $('share-toggle').checked = share === true;
  $('share-status').classList.toggle('ok', share === true);
  $('share-status').textContent = share === true ? `Sharing is on. ${use.waiting} waiting to send.`
    : share === false ? 'Sharing is off. Nothing is queued or sent.' : 'Not chosen yet. Nothing is queued or sent.';
  $('share-totals').textContent = `Your total so far (an estimate, from prompts you optimized here or inserted): ${use.tokensSaved.toLocaleString()} tokens saved across ${use.prompts.toLocaleString()} ${use.prompts === 1 ? 'prompt' : 'prompts'}.`;
}

$('widget-toggle').addEventListener('change', (e) => chrome.storage.local.set({ ecoPromptWidget: e.target.checked }));
$('water-toggle').addEventListener('change', (e) => chrome.storage.local.set({ ecoPromptWaterNotes: e.target.checked }));
$('energy-toggle').addEventListener('change', (e) => ecoSetEnergyChoice(e.target.checked));
$('share-toggle').addEventListener('change', (e) => ecoSetShareChoice(e.target.checked));
$('share-reset').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'RESET_USER_ID' });
  $('share-status').textContent = 'Anonymous ID reset.';
});
chrome.storage.onChanged.addListener((_, area) => { if (area === 'local' && !$('view-settings').hidden) refreshSettings(); });

// ── Start ────────────────────────────────────────────────────────────────────

tabFromHash();
showWaterNote();
ecoAskOnce().then(whatsNew);
