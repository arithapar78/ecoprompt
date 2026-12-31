// widget/widget.js
// The mini optimizer in the page. Same steps and words as desktop/src/widget.js: change both.
// content/widget.js finds the text box, reads it when this panel asks, and writes to it.

(async () => {
  const $ = (id) => document.getElementById(id);
  $('w-kbd').textContent = navigator.platform.toUpperCase().includes('MAC') ? '⌘↵' : 'Ctrl+↵';

  let replaceMode = false;   // the text box already had text: Insert overwrites it
  let optimized = '';        // the optimizer's text: savings and counts use this
  let output = '';           // what is shown, copied and inserted
  let inputAtOptimize = '';
  let tokTimer = null;
  let grabbing = false;
  let mode = 'unknown';      // is thinking on, as far as the page's buttons say
  let shortAdded = false;    // the short-answer line is in `output`
  let advice = null;

  const TOO_LONG = 'That text box is too long to load (over 20,000 characters). Paste the part you want to shorten.';
  const say = (t, err = false) => { const m = $('w-msg'); m.textContent = t; m.classList.toggle('error', err); };

  // Connect to the content script that opened this frame; the token in the address proves it.
  const tab = await chrome.tabs.getCurrent();
  if (!tab) return;
  const port = chrome.tabs.connect(tab.id, { frameId: 0, name: location.hash.slice(1) });

  function resetResult() {
    optimized = output = '';
    $('w-result').hidden = true;
    say('');
  }

  function load(text) {
    replaceMode = text.length > 0;
    $('w-input').value = text;
    $('w-tok').textContent = countTokens(text);
    resetResult();
  }

  function showOutput() {
    if (!optimized) return;
    const { text, note, added } = EcoShortAnswers.apply(inputAtOptimize, optimized, $('w-short').value);
    shortAdded = added;
    output = text;
    $('w-out').textContent = text;
    $('w-short-note').textContent = note;
    $('w-short-note').hidden = !note;
  }

  function onOptimize() {
    const original = $('w-input').value.trim();
    if (!original) { say('Type or paste a prompt first.', true); return; }
    const { optimized: out, stats: s } = window.EcoPromptOptimizer.getOptimizationStats(original);
    optimized = out;
    inputAtOptimize = $('w-input').value;
    showOutput();
    advice = EcoAdvice.advise(original, mode);
    EcoAdvice.show($('w-advice'), advice, async (a) => {
      if (a.kind === 'local' && !await copy(a.answer)) return false;
      await ecoSaveWater(original, { [a.kind]: EcoWater.WH[a.kind] });
    });
    $('w-stat').textContent = s.tokensSaved > 0
      ? `−${s.tokensSaved} tokens · ${s.percentReduction}% shorter`
      : 'Already lean';
    $('w-trim').style.setProperty('--kept', `${100 - s.percentReduction}%`);
    window.EcoFootprint.showSavings($('w-saved'), s);
    $('w-result').hidden = false;
    say('');
    $('w-insert').focus();
  }

  async function onInsert() {
    if (!optimized || $('w-insert').disabled) return;
    $('w-insert').disabled = true;
    say('Inserting…');
    // Thinking is on for a simple question: the page tells us if it gets switched off.
    const watch = advice?.watch ? { items: [{ kind: 'thinking', wh: EcoWater.WH.thinking }], key: await ecoDigest(inputAtOptimize.trim()) } : null;
    port.postMessage({ type: 'insert', text: output, replace: replaceMode, watch });
  }

  async function copy(text = output) {
    try { await navigator.clipboard.writeText(text); return true; } catch (_) { /* the page may forbid it */ }
    const put = (e) => { e.preventDefault(); e.clipboardData.setData('text/plain', text); };
    document.addEventListener('copy', put, { once: true });
    const ok = document.execCommand('copy');
    document.removeEventListener('copy', put);
    return ok;
  }

  const saveWater = () => ecoSaveWater(inputAtOptimize.trim(), {
    trim: window.EcoPromptOptimizer.calculateSavings(inputAtOptimize.trim(), optimized).energySavedWh,
    short: shortAdded ? EcoWater.WH.short : 0,
  });
  const record = async (outcome) => {
    await ecoRecordUse({ original: inputAtOptimize.trim(), optimized, source: 'widget', outcome });
    await saveWater();
  };

  port.onMessage.addListener(async (m) => {
    if (m.mode) mode = m.mode;
    if (m.type === 'open') {
      load(m.text);
      const ta = $('w-input');
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
      if (m.tooLong) say(TOO_LONG, true);
      else if (replaceMode) say('Loaded what is in the text box. Insert will replace it.');
    }
    if (m.type === 'text' && grabbing) {
      grabbing = false;
      if (!m.text) {
        say(m.tooLong ? TOO_LONG : 'That text box is empty. Type or paste your prompt above and click Optimize.', true);
        $('w-input').focus();
        return;
      }
      load(m.text);
      onOptimize();
    }
    if (m.type === 'inserted') {
      $('w-insert').disabled = false;
      if (m.ok) {
        await record('inserted'); // first: closing removes this page
        port.postMessage({ type: 'close' });
        return;
      }
      const copied = await copy();
      say(copied ? 'This page didn’t accept the text, so it is copied. Paste it with the usual shortcut.' : 'This page didn’t accept the text. Select it above and copy it.', !copied);
      if (copied) record('copied');
    }
  });

  // Pull in what is in the text box now, then optimize it in one step.
  $('w-grab').addEventListener('click', () => { grabbing = true; port.postMessage({ type: 'read' }); });
  const close = () => port.postMessage({ type: 'close' });
  $('w-close').addEventListener('click', close);
  $('w-opt').addEventListener('click', onOptimize);
  $('w-short').value = await ecoGetShortAnswers();
  $('w-short').addEventListener('change', (e) => { showOutput(); ecoSetShortAnswers(e.target.value); });
  $('w-insert').addEventListener('click', onInsert);
  $('w-copy').addEventListener('click', async () => {
    if (!optimized) return;
    const ok = await copy();
    say(ok ? 'Copied.' : 'Could not copy. Use Insert instead.');
    if (ok) saveWater();
  });
  $('w-input').addEventListener('input', () => {
    clearTimeout(tokTimer);
    tokTimer = setTimeout(() => { $('w-tok').textContent = countTokens($('w-input').value); }, 150);
    if (optimized && $('w-input').value !== inputAtOptimize) resetResult();
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      // Close when the key comes up, so the page does not get the key-up of an Esc meant for us.
      window.addEventListener('keyup', close, { once: true });
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      if (document.querySelector('dialog')) return;
      if (optimized && $('w-input').value === inputAtOptimize) onInsert(); else onOptimize();
    }
  });

  // The text box is read only after a yes. A no switches the button off and closes this panel.
  await ecoAsk(ECO_WIDGET_QUESTION);
  if (await ECO_WIDGET_QUESTION.get() === true) port.postMessage({ type: 'start' });
})();
