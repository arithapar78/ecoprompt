// content/widget.js
// The floating button next to the text box someone is typing in, and the frame that holds
// the mini optimizer (widget/widget.html). Same behaviour as the desktop widget
// (desktop/src-tauri/src/widget/mod.rs): this file is the part that finds the text box,
// places the button and puts text back.
//
// Privacy rules:
//   - The text in a box is read ONLY after a real click on our button and a yes to the
//     question the panel asks the first time, and goes only to our own frame. The page cannot see that frame or listen in: it is an extension page, and
//     the two talk over a chrome.runtime port, never window.postMessage.
//   - Never on password fields, or fields the page marks as payment, one-time code or search.
//   - On known AI sites, the labels of the buttons around the box are read with it, only to see
//     if thinking is on (lib/thinking-mode.js). Not the chat.
//   - Nothing is stored or logged from here. The only thing passed on is "thinking was switched
//     off", as a number.
// Cost rules: until a text box has focus this is two passive listeners. No timers, no polling.

(function () {
  const SIZE = 36;               // the button
  const OPEN_W = 404, OPEN_H = 508;
  const MARGIN = 8;
  const MIN_FIELD_W = 120, MIN_FIELD_H = 14;
  const MAX_PREFILL_CHARS = 20000;

  let on = false;
  let field = null;              // the text box in use
  let host = null, root = null, orb = null, frame = null;
  let port = null, token = null; // the open panel, and the secret that proves it is ours
  let inserting = false;

  // ── Which text boxes ───────────────────────────────────────────────────────

  function usable(el) {
    if (!(el instanceof HTMLElement)) return false;
    const input = el instanceof HTMLInputElement;
    if (input ? el.type !== 'text' : !(el instanceof HTMLTextAreaElement || el.isContentEditable)) return false;
    if (el.disabled || el.readOnly || el.getAttribute('aria-readonly') === 'true') return false;
    if (el.getAttribute('role') === 'searchbox' || el.closest('[role="search"]')) return false;
    // Card numbers, one-time codes, and passwords shown as plain text.
    if (/\b(cc-|one-time-code|current-password|new-password)/.test(el.getAttribute('autocomplete') || '')) return false;
    if (input && /passw|passcode|card.?num|cvv|cvc|\botp\b|\bssn\b/i.test(`${el.name} ${el.id}`)) return false;
    const r = el.getBoundingClientRect();
    return r.width >= MIN_FIELD_W && r.height >= MIN_FIELD_H;
  }

  /** The outermost editable element: a click can focus a paragraph inside an editor. */
  function editorOf(el) {
    if (!(el instanceof HTMLElement) || !el.isContentEditable) return el;
    while (el.parentElement?.isContentEditable) el = el.parentElement;
    return el;
  }

  /** What has focus, looking inside open shadow roots. */
  function focused() {
    let el = document.activeElement;
    while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
    return editorOf(el);
  }

  // ── Reading and writing the text box ───────────────────────────────────────

  const isPlain = (el) => el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement;
  const readField = (el) => (isPlain(el) ? el.value : el.querySelector('li') ? readLists(el) : el.innerText);
  const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
  const squash = (s) => s.replace(/\s+/g, ' ').trim();

  /** innerText leaves out list markers, so an editor with a list is read piece by piece. */
  function readLists(el) {
    let out = '';
    const newLine = () => { if (out && !out.endsWith('\n')) out += '\n'; };
    (function walk(node) {
      if (node.nodeType === Node.TEXT_NODE) { out += node.data.replace(/\u200b|\ufeff/g, ''); return; }
      if (!(node instanceof HTMLElement) || node.contentEditable === 'false') return;
      if (node.tagName === 'BR') { out += '\n'; return; }
      const block = /^(P|DIV|LI|UL|OL|PRE|BLOCKQUOTE|H[1-6])$/.test(node.tagName);
      // A paragraph inside a list item continues the marker's line.
      if (block && !/^(- |\d+\. )$/.test(out.slice(out.lastIndexOf('\n') + 1))) newLine();
      if (node.tagName === 'LI') {
        const bullet = node.dataset.list ? node.dataset.list !== 'ordered' : node.parentElement.tagName !== 'OL';
        out += bullet ? '- ' : `${[...node.parentElement.children].indexOf(node) + 1}. `;
      }
      node.childNodes.forEach(walk);
      if (block) newLine();
    })(el);
    return out;
  }

  async function writeField(el, text, replace) {
    if (!el.isConnected) return false;
    el.focus();
    const before = readField(el);
    if (isPlain(el)) {
      if (replace) el.select();
      // insertText keeps the page's undo history and fires the events frameworks listen to.
      document.execCommand('insertText', false, text);
      if (squash(el.value) === squash(before)) {
        const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
        const next = replace ? text : before + text;
        Object.getOwnPropertyDescriptor(proto.prototype, 'value').set.call(el, next);
        el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertReplacementText', data: text }));
      }
    } else {
      if (replace) document.getSelection().selectAllChildren(el);
      await wait(60); // rich editors pick up the new selection a moment later
      // Rich editors handle a paste themselves and keep their own state right. A plain
      // editable box ignores it, and insertText does the job there.
      const data = new DataTransfer();
      data.setData('text/plain', text);
      const paste = new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true, composed: true });
      const handled = !el.dispatchEvent(paste);
      await wait(60);
      if (!handled && readField(el) === before) document.execCommand('insertText', false, text);
    }
    await wait(120);
    const after = readField(el);
    // Some pages put the old text back. Then the panel offers Copy instead of claiming success.
    return squash(after) === squash(replace ? text : before + text) || (after !== before && squash(after).includes(squash(text)));
  }

  // ── Is thinking on? ────────────────────────────────────────────────────────

  function thinkingMode(box = field) {
    if (!box || !window.EcoThinkingMode.supports(location.hostname)) return 'unknown';
    // The box the text field sits in, buttons included; on some sites the model name is above it.
    let area = box.closest('form') || box;
    for (let i = 0; i < 6 && area.parentElement && area.querySelectorAll('button').length < 3; i++) area = area.parentElement;
    const buttons = new Set([...area.querySelectorAll('button, [role="button"], [role="switch"], [role="slider"]'),
      ...document.querySelectorAll('button[data-testid*="model"], button[aria-label*="model" i], button[aria-label*="mode picker" i]')]);
    const controls = [];
    for (const el of [...buttons].slice(0, 60)) {
      if (!el.getClientRects().length || el.contains(box)) continue;
      const state = el.getAttribute('aria-pressed') ?? el.getAttribute('aria-checked');
      const pressed = state === 'true' ? true : state === 'false' ? false : null;
      for (const label of [el.getAttribute('aria-valuetext'), el.innerText, el.getAttribute('aria-label')]) if (label) controls.push({ label, pressed });
    }
    return window.EcoThinkingMode.read(location.hostname, controls);
  }

  // The user was told thinking is on. Look once a second, for two minutes at most, and count the
  // saving only if it really goes off.
  let watching = null;
  function watchThinking(box, saving) {
    clearInterval(watching);
    const until = Date.now() + 120000;
    watching = setInterval(() => {
      if (Date.now() > until || !chrome.runtime?.id) return clearInterval(watching);
      if (thinkingMode(box) !== 'off') return;
      clearInterval(watching);
      chrome.runtime.sendMessage({ type: 'SAVE_WATER', ...saving }).catch(() => {});
    }, 1000);
  }

  // ── The button ─────────────────────────────────────────────────────────────

  function build() {
    host = document.createElement('div');
    // A popover sits above everything on the page, whatever its z-index or transforms.
    host.popover = 'manual';
    host.style.cssText = 'all: initial !important; position: fixed !important; inset: 0 auto auto 0 !important; width: 0 !important; height: 0 !important; overflow: visible !important; color-scheme: light !important;';
    root = host.attachShadow({ mode: 'closed' });
    // The page's own handlers must not take a click on the button for a click outside a menu.
    for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click']) {
      host.addEventListener(type, (e) => e.stopPropagation());
    }
    // The look is .orb from desktop/src/widget.css; the outline is --eco-accent on dark.
    root.innerHTML = `
      <style>
        .orb { position: fixed; width: ${SIZE}px; height: ${SIZE}px; padding: 0; border: 0; border-radius: 8px; background: none; cursor: pointer; box-shadow: 0 1px 4px rgba(0, 0, 0, .16); transition: transform .18s; }
        .orb img { display: block; width: 100%; height: 100%; }
        .orb::after { content: ""; position: absolute; inset: 0; border-radius: inherit; box-shadow: inset 0 0 0 1px rgba(255, 255, 255, .16); }
        .orb:hover { transform: scale(1.06); }
        .orb:active { transform: scale(.94); }
        .orb:focus-visible { outline: 2px solid #8fd68f; outline-offset: 3px; }
        iframe { position: fixed; border: 0; background: none; color-scheme: light; }
        [hidden] { display: none; }
        @media (prefers-reduced-motion: reduce) { .orb { transition: none; } }
      </style>
      <button class="orb" type="button" aria-label="Open EcoPrompt optimizer" title="Optimize this prompt"><img alt="" /></button>`;
    orb = root.querySelector('.orb');
    orb.querySelector('img').src = chrome.runtime.getURL('assets/logo.svg');
    orb.addEventListener('mousedown', (e) => e.preventDefault()); // keep the cursor in the text box
    orb.addEventListener('click', (e) => { if (e.isTrusted) openPanel(); });
  }

  // Inside an open dialog the rest of the page cannot be clicked, so the button goes in there.
  function attach() {
    const parent = field.closest('dialog[open]') || document.documentElement;
    if (host.parentNode !== parent) parent.appendChild(host);
    if (!host.matches(':popover-open')) host.showPopover();
  }

  function place() {
    if (!field) return;
    const r = field.getBoundingClientRect();
    if (!field.isConnected || r.width < MIN_FIELD_W || r.height < MIN_FIELD_H) return void drop();
    const vw = document.documentElement.clientWidth, vh = window.innerHeight;
    if (frame) {
      const w = Math.min(OPEN_W, vw), h = Math.min(OPEN_H, vh);
      const x = Math.max(0, Math.min(r.right - w, vw - w - MARGIN));
      const above = r.top - h - MARGIN;
      const y = above >= MARGIN ? above : Math.max(0, Math.min(r.bottom + MARGIN, vh - h - MARGIN));
      Object.assign(frame.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` });
      return;
    }
    // Bottom right corner of a tall box; middle of the right end of a one-line box.
    const bottom = Math.min(r.bottom, vh);
    const y = r.height < SIZE + 8 ? r.top + (r.height - SIZE) / 2 : bottom - SIZE - MARGIN;
    orb.style.left = `${r.right - SIZE - MARGIN}px`;
    orb.style.top = `${y}px`;
    orb.hidden = r.bottom <= 0 || r.top >= vh;
  }

  let queued = false;
  function placeSoon() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; place(); });
  }
  const sizes = new ResizeObserver(placeSoon);

  function show(el) {
    if (field === el) return;
    drop();
    if (!host) build();
    field = el;
    attach();
    orb.hidden = false;
    place();
    sizes.observe(field);
    window.addEventListener('scroll', placeSoon, { capture: true, passive: true });
    window.addEventListener('resize', placeSoon, { passive: true });
  }

  function drop() {
    closePanel();
    if (!field) return;
    field = null;
    sizes.disconnect();
    window.removeEventListener('scroll', placeSoon, { capture: true });
    window.removeEventListener('resize', placeSoon);
    host.remove();
  }

  // ── The panel ──────────────────────────────────────────────────────────────

  function openPanel() {
    if (frame || !field) return;
    if (!chrome.runtime?.id) return void stop(); // the extension was updated or removed
    token = crypto.randomUUID();
    frame = document.createElement('iframe');
    frame.title = 'EcoPrompt optimizer';
    frame.allow = 'clipboard-write';
    frame.src = `${chrome.runtime.getURL('widget/widget.html')}#${token}`;
    root.appendChild(frame);
    orb.hidden = true;
    place();
    window.addEventListener('pointerdown', onOutside, { capture: true, passive: true });
  }

  function onOutside(e) { if (e.target !== host && !inserting) closePanel(); }

  /** Close the panel. `refocus` puts the cursor back in the text box. */
  function closePanel(refocus = false) {
    if (!frame) return;
    window.removeEventListener('pointerdown', onOutside, { capture: true });
    frame.remove();
    frame = null;
    token = null;
    port?.disconnect();
    port = null;
    if (!field) return;
    orb.hidden = false;
    if (refocus) field.focus();
    place();
  }

  chrome.runtime.onConnect.addListener((p) => {
    // The page could load widget.html itself; only the frame we opened knows the token.
    if (p.sender?.id !== chrome.runtime.id || !token || p.name !== token || port) return p.disconnect();
    port = p;
    const read = () => {
      const text = field ? readField(field) : '';
      const mode = thinkingMode();
      return text.length > MAX_PREFILL_CHARS ? { text: '', tooLong: true, mode } : { text: text.trim() ? text : '', tooLong: false, mode };
    };
    p.onMessage.addListener(async (m) => {
      if (m.type === 'close') closePanel(true);
      if (m.type === 'start') p.postMessage({ type: 'open', ...read() });
      if (m.type === 'read') p.postMessage({ type: 'text', ...read() });
      if (m.type === 'insert' && !inserting) {
        inserting = true;
        let ok = false;
        const box = field;
        try { ok = !!field && await writeField(field, m.text, m.replace); } catch (_) { /* reported below */ }
        inserting = false;
        if (ok && m.watch) watchThinking(box, m.watch);
        if (port !== p) return;
        p.postMessage({ type: 'inserted', ok }); // it asks us to close once this is counted
      }
    });
    p.onDisconnect.addListener(() => { if (port === p) { port = null; closePanel(); } });
  });

  // ── Focus ──────────────────────────────────────────────────────────────────

  function onFocusIn() {
    if (frame) return;
    if (!chrome.runtime?.id) return void stop();
    const el = focused();
    if (el === host) return;
    if (usable(el)) show(el);
    else drop();
  }

  function onFocusOut() {
    // Focus lands on the next element after this event; the window losing focus is not a move.
    setTimeout(() => {
      if (!field || frame || !document.hasFocus()) return;
      const el = focused();
      if (el !== field && el !== host) drop();
    }, 0);
  }

  function start() {
    if (on) return;
    on = true;
    document.addEventListener('focusin', onFocusIn, { capture: true, passive: true });
    document.addEventListener('focusout', onFocusOut, { capture: true, passive: true });
    if (document.hasFocus()) onFocusIn();
  }

  function stop() {
    if (!on) return;
    on = false;
    document.removeEventListener('focusin', onFocusIn, { capture: true });
    document.removeEventListener('focusout', onFocusOut, { capture: true });
    drop();
  }

  // On unless switched off in Settings, like the desktop widget.
  chrome.storage.local.get('ecoPromptWidget', (s) => {
    void chrome.runtime.lastError;
    if (s?.ecoPromptWidget !== false) start();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.ecoPromptWidget) return;
    if (changes.ecoPromptWidget.newValue === false) stop(); else start();
  });
})();
