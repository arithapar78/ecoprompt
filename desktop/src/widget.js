// Floating widget window: collapsed orb next to a text box, expandable mini optimizer.
// Rust owns positioning, focus tracking and pasting; this file is only UI + the optimizer.
import { optimize } from './engine.js';

const $ = (id) => document.getElementById(id);
const tauri = window.__TAURI__;
const { invoke } = tauri.core;
const { listen } = tauri.event;
const IS_MAC = navigator.platform.toUpperCase().includes('MAC');
$('w-kbd').textContent = IS_MAC ? '⌘↵' : 'Ctrl+↵';

let replaceMode = false;   // the text box already had text: Insert overwrites it
let optimized = '';
let inputAtOptimize = '';
let tokTimer = null;

const say = (t, err = false) => { const m = $('w-msg'); m.textContent = t; m.classList.toggle('error', err); };

function setOpen(open) {
  document.body.classList.toggle('open', open);
  document.body.classList.toggle('collapsed', !open);
  $('w-panel').hidden = !open;
}

function resetResult() {
  optimized = '';
  $('w-result').hidden = true;
  say('');
}

$('w-orb').addEventListener('click', () => invoke('widget_expand'));
$('w-close').addEventListener('click', () => invoke('widget_collapse'));

listen('widget-open', (e) => {
  const text = e.payload.text || '';
  replaceMode = text.trim().length > 0;
  setOpen(true);
  $('w-input').value = text;
  $('w-tok').textContent = text ? countTokens(text) : 0;
  resetResult();
  const ta = $('w-input');
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);
  if (replaceMode) say('Loaded what is in the text box. Insert will replace it.');
});
listen('widget-close', () => setOpen(false));

$('w-input').addEventListener('input', () => {
  clearTimeout(tokTimer);
  tokTimer = setTimeout(() => { $('w-tok').textContent = countTokens($('w-input').value); }, 150);
  if (optimized && $('w-input').value !== inputAtOptimize) resetResult();
});

async function onOptimize() {
  const original = $('w-input').value.trim();
  if (!original) { say('Type or paste a prompt first.', true); return; }
  $('w-opt').disabled = true;
  try {
    const { optimized: out, savings: s } = await optimize(original);
    optimized = out;
    inputAtOptimize = $('w-input').value;
    $('w-out').textContent = out;
    $('w-stat').textContent = s.tokensSaved > 0
      ? `−${s.tokensSaved} tokens · ${s.percentReduction}% shorter`
      : 'Already lean';
    $('w-result').hidden = false;
    say('');
    $('w-insert').focus();
  } finally {
    $('w-opt').disabled = false;
  }
}

async function onInsert() {
  if (!optimized) return;
  $('w-insert').disabled = true;
  say('Inserting…');
  try {
    await invoke('widget_insert', { text: optimized, replace: replaceMode });
  } catch (err) {
    say(String(err), true);
    $('w-insert').disabled = false;
    return;
  }
  $('w-insert').disabled = false;
}

$('w-opt').addEventListener('click', onOptimize);
$('w-insert').addEventListener('click', onInsert);
$('w-copy').addEventListener('click', async () => {
  if (!optimized) return;
  try { await navigator.clipboard.writeText(optimized); say('Copied.'); }
  catch (_) { say('Could not copy. Use Insert instead.', true); }
});

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { e.preventDefault(); invoke('widget_collapse'); return; }
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
    e.preventDefault();
    if (optimized && $('w-input').value === inputAtOptimize) onInsert(); else onOptimize();
  }
});
