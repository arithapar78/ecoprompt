// Floating widget window: collapsed orb next to a text box, expandable mini optimizer.
// Rust owns positioning, focus tracking and pasting; this file is only UI + the optimizer.
import { optimize } from './engine.js';
import { recordUse } from './telemetry.js';
import { showSavings } from './footprint.js';
import { shortAnswers } from './short-setting.js';
import { saveWater, showAdvice } from './water.js';

const $ = (id) => document.getElementById(id);
const tauri = window.__TAURI__;
const { invoke } = tauri.core;
const { listen } = tauri.event;
// The same page serves the floating widget (window "widget") and the menu bar / tray
// panel (window "panel").
const WIN_LABEL = (tauri.window?.getCurrentWindow?.().label) ?? window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label ?? 'widget';
const TRAY = WIN_LABEL === 'panel';
const CLOSE_CMD = TRAY ? 'panel_hide' : 'widget_collapse';
const INSERT_CMD = TRAY ? 'panel_insert' : 'widget_insert';
const IS_MAC = navigator.platform.toUpperCase().includes('MAC');
$('w-kbd').textContent = IS_MAC ? '⌘↵' : 'Ctrl+↵';

let replaceMode = false;   // the text box already had text: Insert overwrites it
let optimized = '';        // the optimizer's text: savings and counts use this
let output = '';           // what is shown, copied and inserted
let inputAtOptimize = '';
let tokTimer = null;
let shortAdded = false;    // the short-answer line is in `output`
let tooLong = false;       // the text box held more than the widget will load

const TOO_LONG = 'That text box is too long to load (over 20,000 characters). Paste the part you want to shorten.';
const say = (t, err = false) => { const m = $('w-msg'); m.textContent = t; m.classList.toggle('error', err); };

function setOpen(open) {
  document.body.classList.toggle('open', open);
  document.body.classList.toggle('collapsed', !open);
  $('w-panel').hidden = !open;
}

function resetResult() {
  optimized = output = '';
  $('w-result').hidden = true;
  say('');
}

$('w-orb').addEventListener('click', () => invoke('widget_expand'));
$('w-close').addEventListener('click', () => invoke(CLOSE_CMD));

listen('widget-open', (e) => {
  const text = e.payload.text || '';
  tooLong = !!e.payload.tooLong;
  replaceMode = text.trim().length > 0;
  setOpen(true);
  $('w-input').value = text;
  $('w-tok').textContent = text ? countTokens(text) : 0;
  resetResult();
  const ta = $('w-input');
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);
  if (tooLong) say(TOO_LONG, true);
  else if (replaceMode) say('Loaded what is in the text box. Insert will replace it.');
});
listen('widget-close', () => setOpen(false));

$('w-input').addEventListener('input', () => {
  clearTimeout(tokTimer);
  tokTimer = setTimeout(() => { $('w-tok').textContent = countTokens($('w-input').value); }, 150);
  if (optimized && $('w-input').value !== inputAtOptimize) resetResult();
});

function showOutput() {
  if (!optimized) return;
  const { text, note, added } = window.EcoShortAnswers.apply(inputAtOptimize, optimized, $('w-short').value);
  shortAdded = added;
  output = text;
  $('w-out').textContent = text;
  $('w-short-note').textContent = note;
  $('w-short-note').hidden = !note;
}
shortAnswers($('w-short'), showOutput);

async function onOptimize() {
  const original = $('w-input').value.trim();
  if (!original) { say('Type or paste a prompt first.', true); return; }
  $('w-opt').disabled = true;
  try {
    const { optimized: out, savings: s } = await optimize(original);
    optimized = out;
    inputAtOptimize = $('w-input').value;
    showOutput();
    showAdvice($('w-advice'), original);
    $('w-stat').textContent = s.tokensSaved > 0
      ? `−${s.tokensSaved} tokens · ${s.percentReduction}% shorter`
      : 'Already lean';
    $('w-trim').style.setProperty('--kept', `${100 - s.percentReduction}%`);
    showSavings($('w-saved'), s);
    $('w-result').hidden = false;
    say('');
    $('w-insert').focus();
  } finally {
    $('w-opt').disabled = false;
  }
}

const countWater = () => saveWater(inputAtOptimize.trim(), {
  trim: window.EcoPromptOptimizer.calculateSavings(inputAtOptimize.trim(), optimized).energySavedWh,
  short: shortAdded ? window.EcoWater.WH.short : 0,
});

async function onInsert() {
  if (!optimized) return;
  $('w-insert').disabled = true;
  say('Inserting…');
  try {
    const how = await invoke(INSERT_CMD, { text: output, replace: replaceMode });
    if (TRAY) say(how === 'inserted' ? 'Inserted.' : 'Copied. Paste where you want it.');
    // Counts only, and only sent if the user opted in (Rust decides).
    recordUse({ original: inputAtOptimize.trim(), optimized, source: TRAY ? 'menubar' : 'widget', outcome: how });
    countWater();
  } catch (err) {
    say(String(err), true);
    $('w-insert').disabled = false;
    return;
  }
  $('w-insert').disabled = false;
}

// Pull in what was in the text box when the widget opened, then optimize it in one step.
$('w-grab').addEventListener('click', async () => {
  let text = '';
  try { text = await invoke('widget_field_text'); } catch (_) { /* handled below */ }
  if (!text.trim()) {
    say(tooLong ? TOO_LONG : 'Couldn’t read this app’s text box. Paste your prompt above and click Optimize.', true);
    $('w-input').focus();
    return;
  }
  replaceMode = true;
  $('w-input').value = text;
  $('w-tok').textContent = countTokens(text);
  resetResult();
  await onOptimize();
});
$('w-opt').addEventListener('click', onOptimize);
$('w-insert').addEventListener('click', onInsert);
$('w-copy').addEventListener('click', async () => {
  if (!optimized) return;
  try { await navigator.clipboard.writeText(output); say('Copied.'); countWater(); }
  catch (_) { say('Could not copy. Use Insert instead.', true); }
});

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { e.preventDefault(); invoke(CLOSE_CMD); return; }
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
    e.preventDefault();
    if (optimized && $('w-input').value === inputAtOptimize) onInsert(); else onOptimize();
  }
});

if (TRAY) {
  document.body.classList.add('tray');
  setOpen(true);
  const showInsert = (ok) => { $('w-insert').hidden = !ok; };
  invoke('panel_info').then((i) => showInsert(i.insert)).catch(() => {});
  listen('panel-open', (e) => {
    showInsert(e.payload?.insert !== false);
    replaceMode = false;
    $('w-input').value = '';
    $('w-tok').textContent = 0;
    resetResult();
    $('w-input').focus();
    say(e.payload?.insert === false ? 'Optimize, then Copy and paste where you want it.' : '');
  });
  listen('panel-close', () => { resetResult(); });
}
