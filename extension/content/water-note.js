// content/water-note.js
// The note "You saved about 8 mL of water this session", shown for a few seconds on the page
// the user is on after they leave an AI site. The text comes from the service worker
// (lib/water-ledger.js). Reads nothing on the page. No timers until a note is shown.

(function () {
  const SHOW_MS = 9000;
  let host = null, timer = null;

  function close() {
    clearTimeout(timer);
    host?.remove();
    host = null;
  }

  function show({ headline, detail }) {
    close();
    host = document.createElement('div');
    host.popover = 'manual';
    host.style.cssText = 'all: initial !important; position: fixed !important; inset: auto 16px 16px auto !important; border: 0 !important; background: none !important; overflow: visible !important;';
    const root = host.attachShadow({ mode: 'closed' });
    // Colours are --eco-readout, --eco-readout-1, --eco-readout-2 and --eco-accent on dark.
    root.innerHTML = `
      <style>
        .note { display: flex; align-items: center; gap: 12px; max-width: 340px; box-sizing: border-box; padding: 14px 16px; font: 14px/1.4 system-ui, sans-serif; color: #f1f7ee; background: #123a2b; border-radius: 22px 4px 22px 4px; box-shadow: 0 3px 12px rgba(0, 0, 0, .25); }
        img { width: 32px; height: 32px; flex: none; }
        b, span { display: block; }
        span { margin-top: 2px; font-size: 12px; color: #b9d3c2; }
        button { flex: none; width: 24px; height: 24px; padding: 0; border: 0; border-radius: 8px 2px 8px 2px; font: 700 14px/1 system-ui, sans-serif; color: inherit; background: rgba(255, 255, 255, .14); cursor: pointer; }
        button:focus-visible { outline: 2px solid #8fd68f; }
      </style>
      <div class="note" role="status"><img alt="" /><div><b></b><span></span></div><button type="button" aria-label="Close">×</button></div>`;
    root.querySelector('img').src = chrome.runtime.getURL('assets/logo.svg');
    root.querySelector('b').textContent = `${headline}.`;
    root.querySelector('span').textContent = detail;
    root.querySelector('button').addEventListener('click', close);
    document.documentElement.appendChild(host);
    host.showPopover();
    timer = setTimeout(close, SHOW_MS);
  }

  chrome.runtime.onMessage.addListener((m, sender, reply) => {
    if (m.type !== 'WATER_NOTE' || sender.id !== chrome.runtime.id) return;
    const visible = document.visibilityState === 'visible';
    if (visible) show(m.note);
    reply({ shown: visible });
  });
})();
