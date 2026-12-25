// lib/energy-consent.js
// Asks once, in the popup or on the Settings page, before EcoPrompt records anything about
// the pages the user visits. The Chrome Web Store requires this even for data that never
// leaves the computer. Until the answer is yes, content-script.js measures nothing and the
// service worker keeps nothing. The answer can be changed in Settings, About.
//
// chrome.storage.local.ecoPromptEnergy: true = on, false = off, missing = not asked yet.

const ECO_ENERGY_KEY = 'ecoPromptEnergy';

const ECO_ENERGY_QUESTION = `
  <h2 id="eco-ask-title" tabindex="-1" autofocus>Turn on energy estimates?</h2>
  <p>EcoPrompt can estimate how much power the pages you use take.</p>
  <p><b>What it looks at:</b> the address and title of the page you are on (to recognize AI tools), and how large and busy the page is.</p>
  <p><b>What it keeps:</b> the site name, the time and the estimated watts, plus daily totals for 30 days. This stays on this computer and is never sent.</p>
  <p class="eco-ask-note">The prompt optimizer works either way. You can change this in Settings, About.</p>
  <div class="eco-ask-actions">
    <button type="button" data-answer="no">Not now</button>
    <button type="button" data-answer="yes">Turn on</button>
  </div>`;

async function ecoGetEnergyChoice() {
  return (await chrome.storage.local.get(ECO_ENERGY_KEY))[ECO_ENERGY_KEY];
}

async function ecoSetEnergyChoice(on) {
  await chrome.storage.local.set({ [ECO_ENERGY_KEY]: on === true });
}

/** Show the question if it was never answered. Closing it with Esc counts as "Not now". */
async function ecoAskEnergyOnce() {
  if (typeof (await ecoGetEnergyChoice()) === 'boolean') return;
  const dialog = document.createElement('dialog');
  dialog.className = 'eco-ask';
  dialog.setAttribute('aria-labelledby', 'eco-ask-title');
  dialog.innerHTML = ECO_ENERGY_QUESTION;
  document.body.appendChild(dialog);
  dialog.addEventListener('click', (e) => {
    const answer = e.target.dataset?.answer;
    if (answer) ecoSetEnergyChoice(answer === 'yes');
  });
  dialog.addEventListener('cancel', (e) => { e.preventDefault(); ecoSetEnergyChoice(false); });
  // Also closes when the other page (popup or Settings) was answered first.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[ECO_ENERGY_KEY]) dialog.remove();
  });
  dialog.showModal();
}

ecoAskEnergyOnce();
