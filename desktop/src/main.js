import { optimize } from './engine.js';
import { showSavings } from './footprint.js';
import { initEnergy } from './energy.js';
import { initDebug } from './debug.js';
import { recordUse } from './telemetry.js';
import { shortAnswers } from './short-setting.js';
import { initClaudeCode } from './claude-code.js';
import { initWater, saveWater, showAdvice } from './water.js';
import { initWhatsNew } from './whats-new.js';

const TOKEN_DEBOUNCE_MS = 150;
const COPY_FEEDBACK_MS = 1400;

const $ = (id) => document.getElementById(id);
const input = $('input');
const optimizeBtn = $('optimize');
const copyBtn = $('copy');
let lastOptimized = '';   // what is shown and copied, with the short-answer line if it is on
let lastRun = null;       // { original, optimized } from the optimizer alone
let shortAdded = false;   // the short-answer line is in lastOptimized
let debounceId = null;
let copyTimer = null;

if (navigator.platform.toUpperCase().includes('MAC')) document.documentElement.classList.add('mac');
$('kbd').textContent = navigator.platform.toUpperCase().includes('MAC') ? '⌘↵' : 'Ctrl+↵';

// Same conversions and rounding as the extension's lib/optimizer-ui.js.
function formatSavings(s) {
  const wh = s.energySavedWh;
  return {
    energy: wh < 0.001 ? (wh * 1000).toFixed(4) : wh.toFixed(6),
    unit: wh < 0.001 ? 'mWh' : 'Wh',
    water: (s.waterSavedLiters * 1000).toFixed(6),
    co2: (s.co2SavedGrams * 1000).toFixed(3),
  };
}

input.addEventListener('input', () => {
  clearTimeout(debounceId);
  debounceId = setTimeout(() => { $('live-tokens').textContent = countTokens(input.value); }, TOKEN_DEBOUNCE_MS);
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
  const { text, note, added } = window.EcoShortAnswers.apply(lastRun.original, lastRun.optimized, $('short-toggle').value);
  shortAdded = added;
  lastOptimized = text;
  $('output').textContent = text;
  $('short-note').textContent = note;
  $('short-note').hidden = !note;
}
shortAnswers($('short-toggle'), showOutput);
initClaudeCode();
initWater();
const whatsNew = initWhatsNew();

async function onOptimize() {
  const original = input.value.trim();
  if (!original) return;
  optimizeBtn.disabled = true;
  try {
    const { optimized, savings: s } = await optimize(original);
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
    showSavings($('saved-note'), s);
    showSpelling(original);
    showAdvice($('advice'), original);
    $('result').classList.remove('hidden');
    // Counts only, and only sent if the user opted in (Rust decides).
    recordUse({ original, optimized, source: 'app', outcome: 'optimized' });
    saveWater(original, { trim: s.energySavedWh });
  } finally {
    optimizeBtn.disabled = false;
  }
}
optimizeBtn.addEventListener('click', onOptimize);
window.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); onOptimize(); }
});

copyBtn.addEventListener('click', async () => {
  if (!lastOptimized) return;
  if (shortAdded) saveWater(lastRun.original, { short: window.EcoWater.WH.short });
  try { await navigator.clipboard.writeText(lastOptimized); }
  catch (_) { /* Phase 2 moves clipboard to the Tauri plugin */ }
  copyBtn.textContent = 'Copied';
  clearTimeout(copyTimer);
  copyTimer = setTimeout(() => { copyBtn.textContent = 'Copy'; }, COPY_FEEDBACK_MS);
});

// ── Tauri bridge: quick optimize + settings (no-ops when run in a plain browser)
const tauri = window.__TAURI__;
if (tauri) {
  const { listen } = tauri.event;
  const { invoke } = tauri.core;

  // Rust owns the hotkey/clipboard/toast; it asks this webview to do the text
  // work (the optimizer is JS) and sends the answer back. Never log the text.
  listen('quick-optimize', async (e) => {
    const { id, text } = e.payload;
    const { optimized, savings } = await optimize(text);
    await invoke('quick_optimize_result', {
      id, optimized, tokensSaved: savings.tokensSaved, percent: savings.percentReduction,
    });
  });

  const shortcutInput = $('shortcut');
  const shortcutMsg = $('shortcut-msg');
  const recordBtn = $('shortcut-record');
  const IS_MAC = navigator.platform.toUpperCase().includes('MAC');

  const pretty = (a) => a.replace('CommandOrControl', IS_MAC ? '⌘' : 'Ctrl').replaceAll('+', ' + ');
  const say = (text, error = false) => {
    shortcutMsg.textContent = text;
    shortcutMsg.classList.toggle('error', error);
  };

  let current = '';
  invoke('get_settings').then((s) => {
    current = s.shortcut;
    shortcutInput.value = pretty(current);
    if (IS_MAC) {
      $('dock-setting').hidden = false;
      $('hide-dock').checked = !!s.hide_dock_when_closed;
    }
  });
  $('hide-dock').addEventListener('change', async (e) => {
    try { await invoke('set_hide_dock', { enabled: e.target.checked }); }
    catch (err) { e.target.checked = !e.target.checked; }
  });

  // Light or dark: the top bar button picks one, the Settings checkbox follows the computer.
  const themeBtn = $('theme-btn'), themeAuto = $('theme-auto');
  const darkNow = window.matchMedia('(prefers-color-scheme: dark)');
  const labelTheme = () => {
    themeBtn.title = `Switch to ${darkNow.matches ? 'light' : 'dark'} mode`;
    themeBtn.setAttribute('aria-label', themeBtn.title);
  };
  darkNow.addEventListener('change', labelTheme);
  labelTheme();
  invoke('get_settings').then((s) => { themeAuto.checked = !s.theme; });
  async function setTheme(theme) {
    try { await invoke('set_theme', { theme }); themeAuto.checked = !theme; }
    catch (_) { themeAuto.checked = !(await invoke('get_settings')).theme; }
  }
  const shownTheme = () => (darkNow.matches ? 'dark' : 'light');
  themeBtn.addEventListener('click', () => setTheme(darkNow.matches ? 'light' : 'dark'));
  themeAuto.addEventListener('change', () => setTheme(themeAuto.checked ? null : shownTheme()));

  // Floating widget: toggle, permission status, first-run banner.
  const wToggle = $('widget-toggle'), wStatus = $('widget-status'), wGrant = $('widget-grant');
  const wRecheck = $('widget-recheck'), wHint = $('widget-hint'), wBanner = $('widget-banner');
  async function refreshWidget() {
    let st;
    try { st = await invoke('widget_status'); } catch (_) { return null; }
    wToggle.checked = st.enabled;
    $('widget-seen').textContent = st.last_seen ? `Last seen in another app: ${st.last_seen}` : '';
    wToggle.disabled = !st.supported;
    wStatus.className = 'perm';
    wGrant.hidden = wRecheck.hidden = true;
    if (!st.supported) {
      wStatus.textContent = IS_MAC || navigator.platform.toUpperCase().includes('WIN') ? 'Not available on this system yet.' : 'Not available on Linux: the floating widget and Insert need to read and type into other apps, which Linux (Wayland) blocks. The menu bar panel and the quick-optimize hotkey still work; use Copy.';
    } else if (st.trusted) {
      wStatus.classList.add('ok');
      wStatus.textContent = !st.enabled ? 'Off.'
        : st.everywhere ? 'Ready. The widget appears next to text boxes.'
          : 'Ready in the apps you chose in System Settings.';
      wHint.hidden = true;
      if (st.enabled && !st.everywhere) {
        wGrant.textContent = 'Choose more apps';
        wGrant.hidden = false;
      }
    } else {
      wStatus.classList.add('warn');
      wStatus.textContent = st.revoked
        ? 'macOS permission was removed while EcoPrompt was running (this happens when the app is rebuilt or updated without a signature). The widget is off until you grant it again.'
        : 'Needs your permission in macOS to see which text box you are typing in.';
      wGrant.textContent = st.revoked ? 'Allow EcoPrompt again' : 'Allow EcoPrompt';
      wGrant.hidden = wRecheck.hidden = false;
    }
    const dismissed = localStorage.getItem('widget-banner-dismissed') === '1';
    wBanner.hidden = !(st.supported && st.enabled && !st.trusted && !dismissed);
    return st;
  }
  wToggle.addEventListener('change', async () => {
    try { await invoke('set_widget_enabled', { enabled: wToggle.checked }); } catch (_) { wToggle.checked = !wToggle.checked; }
    refreshWidget();
  });
  let asked = false;
  async function grant() {
    // First click: macOS shows its own permission box (it adds EcoPrompt to the list with
    // its switch, and the box has an "Open System Settings" button). Clicking again opens
    // the Settings pane directly.
    const before = await invoke('widget_status').catch(() => null);
    if (asked || before?.trusted) await invoke('open_accessibility_settings');
    else await invoke('request_accessibility');
    asked = true;
    const st = await refreshWidget();
    if (!IS_MAC || !st || st.trusted) return;
    wHint.hidden = false;
    wHint.textContent = !st.bundled ? devHint(st)
      : st.add_by_hand ? byHand(st, 'EcoPrompt')
        : 'Click “Open System Settings” in the box macOS just showed, then switch EcoPrompt on. No box, or no EcoPrompt in the list? Click the button again to open the list yourself.';
    watchForGrant();
  }
  // macOS 27.3+ shows no box: the user adds the app and picks what it may control.
  const byHand = (st, name) => `In System Settings → Privacy & Security → ${st.pane}, click +, pick ${name}, then “Choose Apps”. Add the apps you write prompts in and set each to “At Any Time”. The widget works only in those apps.`;
  // Under `tauri dev` macOS gives the permission to the app that started us.
  const devHint = (st) => 'This is a test version started from another app, so allow that app (Terminal or VS Code), not EcoPrompt. '
    + (st.add_by_hand ? byHand(st, 'Terminal or VS Code') : `Switch it on in System Settings → Privacy & Security → ${st.pane}.`)
    + ' Then quit both and start again.';
  // The user is in System Settings now, so our window gets no focus event: look every
  // 1.5 s for up to 3 minutes, and stop as soon as access is there.
  let watch = null;
  function watchForGrant() {
    clearInterval(watch);
    const until = Date.now() + 180000;
    watch = setInterval(async () => {
      const st = await refreshWidget();
      if (st?.trusted || Date.now() > until) clearInterval(watch);
    }, 1500);
  }
  async function recheck() {
    const st = await refreshWidget();
    if (!IS_MAC || !st || st.trusted) return;
    wHint.hidden = false;
    wHint.textContent = st.bundled
      ? 'macOS still says no. If EcoPrompt is already switched on, that entry is from an older version: select it, click − to remove it, then click Allow EcoPrompt again. Still stuck? Quit EcoPrompt and reopen it.'
      : 'macOS still says no. ' + devHint(st);
  }
  wGrant.addEventListener('click', grant);
  wRecheck.addEventListener('click', recheck);
  $('widget-banner-grant').addEventListener('click', () => {
    localStorage.setItem('widget-banner-dismissed', '1');
    wBanner.hidden = true;
    window.ecoSelectTab?.('tab-settings');
    grant();
  });
  document.addEventListener('settings-shown', refreshWidget);
  window.addEventListener('focus', refreshWidget);
  refreshWidget();

  // Updates: only when the user clicks. Never automatic.
  const updMsg = $('upd-msg'), updCheck = $('upd-check'), updInstall = $('upd-install');
  const updSay = (t, error = false) => { updMsg.textContent = t; updMsg.classList.toggle('error', error); };
  updCheck.addEventListener('click', async () => {
    updCheck.disabled = true; updInstall.hidden = true; updSay('Checking…');
    try {
      const u = await invoke('check_update');
      if (u) { updSay(`Version ${u.version} is available.`); updInstall.hidden = false; }
      else updSay('You have the latest version.');
    } catch (err) {
      updSay('Could not check for updates. Check your connection, or download the latest version from learntav.com.', true);
    } finally { updCheck.disabled = false; }
  });
  updInstall.addEventListener('click', async () => {
    updInstall.disabled = true; updCheck.disabled = true; updSay('Downloading and installing…');
    try { await invoke('install_update'); }
    catch (err) { updSay('Update failed. Try again, or download the latest version from learntav.com.', true); updInstall.disabled = false; updCheck.disabled = false; }
  });

  listen('shortcut-error', (e) => {
    window.ecoSelectTab?.('tab-settings');
    say(e.payload, true);
  });

  // Turn a keydown into a Tauri accelerator string, e.g. "CommandOrControl+Shift+E".
  function toAccelerator(e) {
    const mods = [];
    if (e.metaKey || e.ctrlKey) mods.push('CommandOrControl');
    if (e.altKey) mods.push('Alt');
    if (e.shiftKey) mods.push('Shift');
    let key = null;
    if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
    else if (/^Digit\d$/.test(e.code)) key = e.code.slice(5);
    else if (/^F\d{1,2}$/.test(e.code)) key = e.code;
    if (!key || !mods.length) return null;
    return [...mods, key].join('+');
  }

  // Two recorders share one keydown listener: quick-optimize and the optimizer panel.
  function makeRecorder({ input, button, msg, command, getCurrent, setCurrent }) {
    const r = { recording: false, input, say(t, err = false) { msg.textContent = t; msg.classList.toggle('error', err); } };
    r.stop = () => {
      r.recording = false;
      input.classList.remove('recording');
      button.textContent = 'Change';
      input.value = pretty(getCurrent());
    };
    button.addEventListener('click', () => {
      if (r.recording) return r.stop();
      recorders.forEach((o) => o !== r && o.recording && o.stop());
      r.recording = true;
      input.classList.add('recording');
      input.value = 'Press new keys…';
      button.textContent = 'Cancel';
      r.say('');
    });
    r.command = command; r.setCurrent = setCurrent;
    return r;
  }
  const recorders = [];
  recorders.push(makeRecorder({ input: shortcutInput, button: recordBtn, msg: shortcutMsg, command: 'set_shortcut', getCurrent: () => current, setCurrent: (v) => { current = v; } }));
  let panelCurrent = '';
  const panelInput = $('panel-shortcut');
  invoke('get_settings').then((s) => { panelCurrent = s.panel_shortcut; panelInput.value = pretty(panelCurrent); });
  recorders.push(makeRecorder({ input: panelInput, button: $('panel-shortcut-record'), msg: $('panel-shortcut-msg'), command: 'set_panel_shortcut', getCurrent: () => panelCurrent, setCurrent: (v) => { panelCurrent = v; } }));
  listen('panel-shortcut-error', (e) => { window.ecoSelectTab?.('tab-settings'); recorders[1].say(e.payload, true); });
  window.addEventListener('keydown', async (e) => {
    const r = recorders.find((x) => x.recording);
    if (!r) return;
    e.preventDefault();
    if (e.key === 'Escape') return r.stop();
    const accel = toAccelerator(e);
    if (!accel) { r.say('Use Cmd/Ctrl or Alt with a letter, number or F-key.', true); return; }
    try {
      await invoke(r.command, { accelerator: accel });
      r.setCurrent(accel);
      r.say('Saved.');
    } catch (err) {
      r.say(String(err), true);
    }
    r.stop();
  }, true);

  const weekly = $('weekly-toggle');
  invoke('get_settings').then((st) => { weekly.checked = !!st.weekly_update_check; });
  weekly.addEventListener('change', async () => {
    try { await invoke('set_weekly_update_check', { enabled: weekly.checked }); } catch (_) { weekly.checked = !weekly.checked; }
  });

  // Anonymous token counts: opt-in toggle, local running totals, reset ID.
  const shareToggle = $('share-toggle'), shareStatus = $('share-status'), shareTotals = $('share-totals');
  const shareAsk = $('share-ask');
  async function answerShare(share) {
    try { await invoke('telemetry_set_consent', { share }); } catch (_) { shareAsk.close(); return; }
    refreshShare();
  }
  $('share-ask-yes').addEventListener('click', () => answerShare(true));
  $('share-ask-no').addEventListener('click', () => answerShare(false));
  // Esc means no.
  shareAsk.addEventListener('cancel', (e) => { e.preventDefault(); answerShare(false); });
  async function refreshShare() {
    let st;
    try { st = await invoke('telemetry_status'); } catch (_) { return; }
    shareToggle.checked = st.consent === true;
    shareStatus.textContent = st.consent === true ? `Sharing is on. ${st.queueLen} waiting to send.` : st.consent === false ? 'Sharing is off. Nothing is queued or sent.' : 'Not chosen yet. Nothing is queued or sent.';
    // Asked once: closes for good as soon as there is an answer, given here or in Settings.
    if (st.consent == null) { if (!shareAsk.open) shareAsk.showModal(); }
    else {
      if (shareAsk.open) shareAsk.close();
      whatsNew();
    }
    shareTotals.textContent = `Your total so far (an estimate, from prompts you optimized here or inserted): ${st.totalTokensSaved.toLocaleString()} tokens saved across ${st.totalInserts.toLocaleString()} prompts.`;
  }
  shareToggle.addEventListener('change', async () => {
    try { await invoke('telemetry_set_consent', { share: shareToggle.checked }); } catch (_) { shareToggle.checked = !shareToggle.checked; }
    refreshShare();
  });
  $('share-reset').addEventListener('click', async () => { await invoke('telemetry_reset_id'); shareStatus.textContent = 'Anonymous ID reset.'; });
  document.addEventListener('settings-shown', refreshShare);
  window.addEventListener('focus', refreshShare);
  refreshShare();

  // First launch: offer "Start at login" so the menu bar optimizer is always there.
  (async () => {
    const banner = $('login-banner');
    if (!banner || localStorage.getItem('login-banner-dismissed') === '1') return;
    try { if (await invoke('get_autostart')) return; } catch (_) { return; }
    banner.hidden = false;
    $('login-banner-yes').addEventListener('click', async () => {
      try { await invoke('set_autostart', { enabled: true }); } catch (_) {}
      localStorage.setItem('login-banner-dismissed', '1'); banner.hidden = true;
    });
    $('login-banner-no').addEventListener('click', () => { localStorage.setItem('login-banner-dismissed', '1'); banner.hidden = true; });
  })();
}

initEnergy();
initDebug();

// Compact mode: shrink the window to a small always-on-top strip, and back.
(() => {
  const btn = $('compact-btn');
  const invoke = window.__TAURI__?.core?.invoke;
  if (!btn || !invoke) return;
  btn.addEventListener('click', async () => {
    const on = !document.documentElement.classList.contains('compact');
    try { await invoke('set_compact', { compact: on }); } catch (_) { return; }
    document.documentElement.classList.toggle('compact', on);
    btn.setAttribute('aria-pressed', String(on));
    btn.title = on ? 'Restore full size' : 'Shrink to a small window (stays on top)';
    btn.setAttribute('aria-label', btn.title);
    if (on) document.getElementById('tab-optimizer')?.click();
  });
})();
