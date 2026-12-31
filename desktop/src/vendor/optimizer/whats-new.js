// lib/whats-new.js
// What changed, for the "What's new" window and the About page. Both apps use the same words
// (npm run sync:optimizer). To announce something new, change the list and raise ID.
(function () {

const ID = 1;
const ITEMS = [
  ['Thinking check', 'Easy question? EcoPrompt reminds you to turn thinking off. This saves the most.'],
  ['Answers without AI', 'Sums and unit conversions are worked out on your computer.'],
  ['Short answers', 'Simple questions now ask the AI to keep it brief. Change this under the prompt box.'],
  ['Big job check', 'Before a video or a long AI job, a nudge to try a small draft first.'],
  ['Right the first time', 'A hint when your prompt is missing a detail, such as a length.'],
  ['Water saved', 'When you finish with an AI, see how much water you saved. It shows from 1 mL up.'],
];

function list(ul) {
  ul.replaceChildren(...ITEMS.map(([title, text]) => {
    const li = document.createElement('li'), b = document.createElement('b'), span = document.createElement('span');
    b.textContent = title;
    span.textContent = text;
    li.append(b, span);
    return li;
  }));
}

/** Open the window once per ID. `seen` is the last ID shown, `save` stores the new one. */
function once(dialog, seen, save) {
  if (seen >= ID || dialog.open) return;
  open(dialog);
  save(ID);
}
function open(dialog) {
  list(dialog.querySelector('ul'));
  dialog.showModal();
}

window.EcoWhatsNew = { ID, ITEMS, list, once, open };
})();
