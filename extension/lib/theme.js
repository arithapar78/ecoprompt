// lib/theme.js
// Light or dark for every EcoPrompt page. Loaded in <head>, before the page draws.
// chrome.storage.local.ecoPromptTheme: 'dark' or 'light' = picked by the user, missing =
// match the computer (same as the desktop app). theme.css reads the `light` class on <body>.

(function () {
  const KEY = 'ecoPromptTheme';
  const system = window.matchMedia('(prefers-color-scheme: dark)');
  let choice = null;

  // The toolbar popup is the same page in a small window.
  window.EcoPopup = new URLSearchParams(location.search).has('popup');
  document.documentElement.classList.toggle('popup', window.EcoPopup);

  const isDark = () => (choice ? choice === 'dark' : system.matches);

  function apply() {
    if (!document.body) return document.addEventListener('DOMContentLoaded', apply, { once: true });
    document.body.classList.toggle('light', !isDark());
    document.dispatchEvent(new CustomEvent('eco-theme'));
  }

  window.EcoTheme = {
    isDark,
    auto: () => choice === null,
    /** 'dark', 'light', or null to match the computer. */
    set(next) {
      if (next) chrome.storage.local.set({ [KEY]: next });
      else chrome.storage.local.remove(KEY);
    },
  };

  const read = (v) => { choice = v === 'dark' || v === 'light' ? v : null; apply(); };
  apply();
  chrome.storage.local.get(KEY).then((s) => read(s[KEY]));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[KEY]) read(changes[KEY].newValue);
  });
  system.addEventListener('change', apply);
})();
