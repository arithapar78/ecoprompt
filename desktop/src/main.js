import { optimize } from './engine.js';
import { initEnergy } from './energy.js';
import { initDebug } from './debug.js';

const TOKEN_DEBOUNCE_MS = 150;
const COPY_FEEDBACK_MS = 1400;

const $ = (id) => document.getElementById(id);
const input = $('input');
const optimizeBtn = $('optimize');
const copyBtn = $('copy');
let lastOptimized = '';
let debounceId = null;
let copyTimer = null;

if (navigator.platform.toUpperCase().includes('MAC')) document.documentElement.classList.add('mac');
$('kbd').textContent = navigator.platform.toUpperCase().includes('MAC') ? '⌘↵' : 'Ctrl+↵';

// Same conversions and rounding as the extension's lib/optimizer-ui.js.
function formatSavings(s) {
  const wh = s.energySavedWh;
  return {
    energy: wh < 0.001 ? (wh * 1000).toFixed(4) : wh.toFixed(6),
    unit: wh < 0.001 ? 'µWh' : 'Wh',
    water: (s.waterSavedLiters * 1000).toFixed(4),
    co2: (s.co2SavedGrams * 1000).toFixed(3),
  };
}

input.addEventListener('input', () => {
  clearTimeout(debounceId);
  debounceId = setTimeout(() => { $('live-tokens').textContent = countTokens(input.value); }, TOKEN_DEBOUNCE_MS);
});

async function onOptimize() {
  const original = input.value.trim();
  if (!original) return;
  optimizeBtn.disabled = true;
  try {
    const { optimized, savings: s } = await optimize(original);
    lastOptimized = optimized;
    $('output').textContent = optimized;
    $('tok-before').textContent = s.originalTokens;
    $('tok-after').textContent = s.optimizedTokens;
    $('tok-saved').textContent = s.tokensSaved;
    $('reduction').textContent = `${s.percentReduction}%`;
    $('words-removed').textContent = `${s.wordsRemoved} words`;
    const f = formatSavings(s);
    $('energy').textContent = f.energy;
    $('energy-unit').textContent = f.unit;
    $('water').textContent = f.water;
    $('co2').textContent = f.co2;
    $('result').classList.remove('hidden');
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

  // Floating widget: toggle, permission status, first-run banner.
  const wToggle = $('widget-toggle'), wStatus = $('widget-status'), wGrant = $('widget-grant');
  const wRecheck = $('widget-recheck'), wHint = $('widget-hint'), wBanner = $('widget-banner');
  async function refreshWidget() {
    let st;
    try { st = await invoke('widget_status'); } catch (_) { return; }
    wToggle.checked = st.enabled;
    $('widget-seen').textContent = st.last_seen ? `Last seen in another app: ${st.last_seen}` : '';
    wToggle.disabled = !st.supported;
    wStatus.className = 'perm';
    wGrant.hidden = wRecheck.hidden = true;
    if (!st.supported) {
      wStatus.textContent = 'Not available on this system yet.';
    } else if (st.trusted) {
      wStatus.classList.add('ok');
      wStatus.textContent = st.enabled ? 'Ready. The widget appears next to text boxes.' : 'Off.';
      wHint.hidden = true;
    } else {
      wStatus.classList.add('warn');
      wStatus.textContent = st.revoked
        ? 'Accessibility access was removed while EcoPrompt was running (this happens when the app is rebuilt or updated without a signature). The widget is off until you grant it again.'
        : 'Needs Accessibility access to see which text box you are typing in.';
      wGrant.textContent = st.revoked ? 'Re-grant Accessibility access' : 'Grant Accessibility access';
      wGrant.hidden = wRecheck.hidden = false;
    }
    const dismissed = localStorage.getItem('widget-banner-dismissed') === '1';
    wBanner.hidden = !(st.supported && st.enabled && !st.trusted && !dismissed);
  }
  wToggle.addEventListener('change', async () => {
    try { await invoke('set_widget_enabled', { enabled: wToggle.checked }); } catch (_) { wToggle.checked = !wToggle.checked; }
    refreshWidget();
  });
  async function grant() {
    await invoke('request_accessibility');
    wHint.hidden = false;
    wHint.textContent = IS_MAC
      ? 'In System Settings → Privacy & Security → Accessibility, turn on EcoPrompt, then come back here. If EcoPrompt is already listed (or after an update), select it, click the − button to remove it, then click + and add EcoPrompt again. Unsigned apps lose this permission when they change.'
      : '';
  }
  wGrant.addEventListener('click', grant);
  wRecheck.addEventListener('click', refreshWidget);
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

  let recording = false;
  function stopRecording() {
    recording = false;
    shortcutInput.classList.remove('recording');
    recordBtn.textContent = 'Change';
    shortcutInput.value = pretty(current);
  }
  recordBtn.addEventListener('click', () => {
    if (recording) return stopRecording();
    recording = true;
    shortcutInput.classList.add('recording');
    shortcutInput.value = 'Press new keys…';
    recordBtn.textContent = 'Cancel';
    say('');
  });
  window.addEventListener('keydown', async (e) => {
    if (!recording) return;
    e.preventDefault();
    if (e.key === 'Escape') return stopRecording();
    const accel = toAccelerator(e);
    if (!accel) { say('Use Cmd/Ctrl or Alt with a letter, number or F-key.', true); return; }
    try {
      await invoke('set_shortcut', { accelerator: accel });
      current = accel;
      say('Saved.');
    } catch (err) {
      say(String(err), true);
    }
    stopRecording();
  }, true);
}

initEnergy();
initDebug();
