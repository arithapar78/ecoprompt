// The "Short answers" choice: simple, always or never. All windows share one saved choice.
const KEY = 'short-answers';

export function shortAnswers(select, onChange) {
  // '1' and '0' are from when this was a switch.
  const saved = () => { const v = localStorage.getItem(KEY); return window.EcoShortAnswers.mode(v === '1' ? true : v === '0' ? false : v); };
  const show = () => { select.value = saved(); onChange(); };
  select.addEventListener('change', () => { localStorage.setItem(KEY, select.value); onChange(); });
  window.addEventListener('storage', (e) => { if (e.key === KEY) show(); }); // changed in another window
  show();
}
