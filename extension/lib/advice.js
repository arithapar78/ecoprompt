// lib/advice.js
// The one line of advice under an optimized prompt, the most useful one only:
//   1. local     the answer itself, for a sum or a conversion
//   2. big       try a small draft first
//   3. thinking  turn thinking off for this one
//   4. missing   add one detail
// The desktop app vendors this file unchanged (npm run sync:optimizer).
(function () {

/** mode: 'on' | 'off' | 'unknown', whether the AI's page has thinking switched on. Only the
 *  in-page widget can know; everywhere else it is 'unknown'. */
function advise(original, mode = 'unknown') {
  const W = window.EcoWater;
  const answer = window.EcoLocalAnswer.answer(original);
  if (answer) return { kind: 'local', answer, text: `Answer: ${answer}. Worked out on your computer, no AI needed.`, button: 'Copy answer', done: `Copied. You saved ${W.about(W.WH.local)} of water (estimate).` };
  const big = window.EcoTaskCheck.bigJob(original);
  if (big) return { kind: 'big', text: big };
  const simple = window.EcoLightTip.tip(original);
  if (simple && mode === 'on') return { kind: 'thinking', watch: true, text: `Thinking is on, and this looks simple. Insert it, then switch thinking off before you send. That saves ${W.about(W.WH.thinking)} of water (estimate).` };
  if (simple && mode !== 'off') return { kind: 'thinking', text: simple, button: 'I turned it off', done: `Counted: ${W.about(W.WH.thinking)} of water saved (estimate).` };
  const missing = window.EcoTaskCheck.missing(original);
  return missing ? { kind: 'missing', text: missing } : null;
}

/** Fill an `.advice` box (a <span> and a <button>). `act(advice)` runs when the button is
 *  clicked and says whether it worked. */
function show(box, advice, act) {
  const text = box.querySelector('span'), button = box.querySelector('button');
  box.hidden = !advice;
  text.textContent = advice?.text ?? '';
  button.hidden = !advice?.button;
  button.textContent = advice?.button ?? '';
  button.onclick = async () => {
    if (await act(advice) === false) return;
    text.textContent = advice.kind === 'local' ? `Answer: ${advice.answer}. ${advice.done}` : advice.done;
    button.hidden = true;
  };
}

window.EcoAdvice = { advise, show };
})();
