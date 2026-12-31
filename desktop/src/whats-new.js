// The "What's new" window: once after an update, and any time from the About page.
const KEY = 'whats-new-seen';
const $ = (id) => document.getElementById(id);

export function initWhatsNew() {
  const N = window.EcoWhatsNew, dialog = $('whats-new');
  N.list($('about-news'));
  $('whats-new-open').addEventListener('click', () => N.open(dialog));
  $('whats-new-ok').addEventListener('click', () => dialog.close());
  $('whats-new-why').addEventListener('click', () => { dialog.close(); window.ecoSelectTab?.('tab-about'); });
  return () => {
    if (document.hidden || document.querySelector('dialog[open]')) return;
    N.once(dialog, Number(localStorage.getItem(KEY)) || 0, (id) => localStorage.setItem(KEY, String(id)));
  };
}
