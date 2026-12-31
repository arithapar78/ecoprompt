// The "Ask for short answers" switch. All windows share one saved choice; off until switched on.
const KEY = 'short-answers';

export function shortAnswers(box, onChange) {
  const show = () => { box.checked = localStorage.getItem(KEY) === '1'; onChange(); };
  box.addEventListener('change', () => { localStorage.setItem(KEY, box.checked ? '1' : '0'); onChange(); });
  window.addEventListener('storage', (e) => { if (e.key === KEY) show(); }); // changed in another window
  show();
}
