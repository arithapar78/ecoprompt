// lib/consent.js
// The questions EcoPrompt asks once and the answers: energy and sharing on its own page
// (popup or full page), and the text box question in the widget. Nothing happens before a yes, and Settings can change either answer later.
//
// Energy: asked before anything is recorded about the pages the user visits. The Chrome Web
// Store requires this even for data that never leaves the computer.
//   chrome.storage.local.ecoPromptEnergy: true = on, false = off, missing = not asked yet.
//
// Sharing: anonymous token counts, same question as the desktop app.
//   ecoPromptShareCounts: true or false; ecoPromptShareQuestion: which wording was answered.
//   Sending more, or more often, needs a higher ECO_SHARE_QUESTION, which asks everyone again.
//   1 = version 10.2.0 (Optimize only, no number stored). 2 = also Insert in the widget.
//
// Widget: asked in the widget's panel the first time it is opened, before the text box is
// read (another Chrome Web Store rule).
//   ecoPromptWidget: true = agreed, false = button off, missing = button shown, not asked yet.
//   ecoPromptWidgetQuestion: which wording was answered. Reading more needs a higher
//   ECO_WIDGET_READS, which asks everyone again. 1 = the text box. 2 = also the labels of the
//   buttons around it on AI sites, to see if thinking is on.
//
// The service worker loads this file too, for the getters.

const ECO_ENERGY_KEY = 'ecoPromptEnergy';
const ECO_SHARE_KEY = 'ecoPromptShareCounts';
const ECO_SHARE_QUESTION_KEY = 'ecoPromptShareQuestion';
const ECO_SHARE_QUESTION = 2;

async function ecoGetEnergyChoice() {
  return (await chrome.storage.local.get(ECO_ENERGY_KEY))[ECO_ENERGY_KEY];
}

async function ecoSetEnergyChoice(on) {
  await chrome.storage.local.set({ [ECO_ENERGY_KEY]: on === true });
}

/** true, false, or undefined when the current question was not answered. An old "no" stands. */
async function ecoGetShareChoice() {
  const s = await chrome.storage.local.get([ECO_SHARE_KEY, ECO_SHARE_QUESTION_KEY]);
  if (s[ECO_SHARE_KEY] === false) return false;
  return s[ECO_SHARE_KEY] === true && s[ECO_SHARE_QUESTION_KEY] === ECO_SHARE_QUESTION ? true : undefined;
}

async function ecoSetShareChoice(on) {
  await chrome.storage.local.set({ [ECO_SHARE_KEY]: on === true, [ECO_SHARE_QUESTION_KEY]: ECO_SHARE_QUESTION });
}

// Short answers (lib/short-answers.js): 'simple' until changed. Not a consent question.
const ecoGetShortAnswers = async () => EcoShortAnswers.mode((await chrome.storage.local.get('ecoPromptShortAnswers')).ecoPromptShortAnswers);
const ecoSetShortAnswers = (mode) => chrome.storage.local.set({ ecoPromptShortAnswers: mode });

const ECO_QUESTIONS = [
  {
    get: ecoGetEnergyChoice,
    set: ecoSetEnergyChoice,
    html: `
      <h2 id="eco-ask-title" class="card-title" tabindex="-1" autofocus>Turn on energy estimates?</h2>
      <p>EcoPrompt can estimate how much power the pages you use take.</p>
      <p><b>What it looks at:</b> the address and title of the page you are on (to recognize AI tools), and how large and busy the page is.</p>
      <p><b>What it keeps:</b> the site name, the time and the estimated watts, plus daily totals for 30 days. This stays on this computer and is never sent.</p>
      <p class="muted">The prompt optimizer works either way. You can change this any time in Settings.</p>
      <div class="ask-actions">
        <button class="ghost" type="button" data-answer="no">Not now</button>
        <button class="btn small" type="button" data-answer="yes">Turn on</button>
      </div>`,
  },
  {
    // Keep this text in step with ecoBuildEvent() in lib/analytics-tracker.js.
    get: ecoGetShareChoice,
    set: ecoSetShareChoice,
    html: `
      <h2 id="eco-ask-title" class="card-title" tabindex="-1" autofocus>Share anonymous token counts?</h2>
      <p>It helps us see how much EcoPrompt saves. It stays off unless you say yes.</p>
      <p><b>What is sent, each time you optimize a prompt here or insert one from the widget:</b> token and character counts before and after, the date and time, a random ID, the optimization level, whether you used this page or the widget, whether the text was inserted or copied, and the extension version.</p>
      <p><b>Never sent:</b> your prompts, your name or email, or the sites you use.</p>
      <p class="muted">You can change this any time in Settings.</p>
      <div class="ask-actions">
        <button class="ghost" type="button" data-answer="no">No thanks</button>
        <button class="btn small" type="button" data-answer="yes">Yes, share counts</button>
      </div>`,
  },
];

const ECO_WIDGET_READS = 2;
const ECO_WIDGET_QUESTION = {
  get: async () => {
    const s = await chrome.storage.local.get(['ecoPromptWidget', 'ecoPromptWidgetQuestion']);
    if (s.ecoPromptWidget === false) return false;
    return s.ecoPromptWidget === true && s.ecoPromptWidgetQuestion === ECO_WIDGET_READS ? true : undefined;
  },
  set: (on) => chrome.storage.local.set({ ecoPromptWidget: on, ecoPromptWidgetQuestion: ECO_WIDGET_READS }),
  html: `
    <h2 id="eco-ask-title" class="card-title" tabindex="-1" autofocus>Let EcoPrompt read this text box?</h2>
    <p><b>What it reads:</b> the text in the box you are typing in, only when you open EcoPrompt there or click its buttons. On AI sites, also the names of the buttons around it, to see if “thinking” is on.</p>
    <p><b>What it does:</b> shortens it on this computer, and changes the box only when you click Insert. Your text is never saved or sent.</p>
    <p class="muted">Asked once. You can switch the button off in EcoPrompt’s Settings.</p>
    <div class="ask-actions">
      <button class="ghost" type="button" data-answer="no">Turn off button</button>
      <button class="btn small" type="button" data-answer="yes">Allow</button>
    </div>`,
};

/** Show a question if it was never answered; resolves once it is. Esc counts as no. */
async function ecoAsk({ get, set, html }) {
  if (typeof (await get()) === 'boolean') return;
  const dialog = document.createElement('dialog');
  dialog.className = 'ask';
  dialog.setAttribute('aria-labelledby', 'eco-ask-title');
  dialog.innerHTML = html;
  document.body.appendChild(dialog);
  await new Promise((resolve) => {
    dialog.addEventListener('click', (e) => {
      const answer = e.target.dataset?.answer;
      if (answer) set(answer === 'yes');
    });
    dialog.addEventListener('cancel', (e) => { e.preventDefault(); set(false); });
    // Also closes when it was answered in another window.
    chrome.storage.onChanged.addListener(async function done() {
      if (typeof (await get()) !== 'boolean') return;
      chrome.storage.onChanged.removeListener(done);
      resolve();
    });
    dialog.showModal();
  });
  dialog.remove();
}

/** Energy first, then sharing. */
async function ecoAskOnce() {
  for (const question of ECO_QUESTIONS) await ecoAsk(question);
}
