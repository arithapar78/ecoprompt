// lib/water-ledger.js
// Service worker only. Keeps how much electricity each kind of saving avoided (an estimate, see
// lib/water-saved.js) and shows one short note when the user leaves the AI tab they saved in.
// Stored on this computer, never sent: numbers per kind. For the open session only, it also
// remembers which tab and site a saving came from (chrome.storage.session, gone when the
// browser closes), to notice when the user leaves that site. No prompt text.

const ECO_WATER_KEY = 'ecoPromptWater';                // local: { byKind }
const ECO_WATER_SESSION = 'ecoPromptWaterSession';     // session: { byKind, tabs: { id: host }, seen: [] }
const ECO_WATER_NOTE = 'ecoPromptWaterNote';           // session: a note no page could show yet
const ECO_WATER_ALARM = 'ecoWaterIdle';
const ECO_WATER_SEEN = 200;

let ecoWaterChain = Promise.resolve();
const ecoWaterTurn = (fn) => (ecoWaterChain = ecoWaterChain.then(fn, fn));
const ecoWaterSession = async () => (await chrome.storage.session.get(ECO_WATER_SESSION))[ECO_WATER_SESSION] ?? { byKind: {}, tabs: {}, seen: [] };
const ecoHost = (url) => { try { return new URL(url).hostname; } catch (_) { return ''; } };

/** items: [{ kind, wh }]; key: the same saving counts once per browser run. */
function ecoWaterAdd({ items, key }, tab) {
  return ecoWaterTurn(async () => {
    const s = await ecoWaterSession();
    const fresh = items.filter((i) => i.kind in EcoWater.KINDS && i.wh > 0 && i.wh < 10 && !s.seen.includes(`${i.kind}:${key}`));
    if (!fresh.length) return;
    const all = (await chrome.storage.local.get(ECO_WATER_KEY))[ECO_WATER_KEY] ?? { byKind: {} };
    for (const { kind, wh } of fresh) {
      s.byKind[kind] = (s.byKind[kind] || 0) + wh;
      all.byKind[kind] = (all.byKind[kind] || 0) + wh;
      s.seen.push(`${kind}:${key}`);
    }
    s.seen = s.seen.slice(-ECO_WATER_SEEN);
    // Our own page is not an AI site: leaving it ends nothing.
    if (tab?.id != null && /^https?:/.test(tab.url || '')) s.tabs[tab.id] = ecoHost(tab.url);
    await chrome.storage.session.set({ [ECO_WATER_SESSION]: s });
    await chrome.storage.local.set({ [ECO_WATER_KEY]: all });
    chrome.alarms.create(ECO_WATER_ALARM, { delayInMinutes: EcoWater.IDLE_MIN });
  });
}

/** The tab closed, or moved to another site. */
function ecoWaterLeft(tabId, url) {
  return ecoWaterTurn(async () => {
    const s = await ecoWaterSession();
    if (!(tabId in s.tabs) || (url && ecoHost(url) === s.tabs[tabId])) return;
    delete s.tabs[tabId];
    await chrome.storage.session.set({ [ECO_WATER_SESSION]: s });
    await ecoWaterEnd(s);
  });
}

/** Show the note if there is at least 1 mL to show; a smaller amount carries on adding up. */
async function ecoWaterEnd(s) {
  const note = EcoWater.summary(s.byKind);
  if (!note) return;
  await chrome.storage.session.set({ [ECO_WATER_SESSION]: { ...s, byKind: {} } });
  if ((await chrome.storage.local.get('ecoPromptWaterNotes')).ecoPromptWaterNotes === false) return;
  await new Promise((r) => { setTimeout(r, 500); });  // let the next tab come to the front
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  try {
    const answer = await chrome.tabs.sendMessage(tab.id, { type: 'WATER_NOTE', note }, { frameId: 0 });
    if (answer?.shown) return;
  } catch (_) { /* a new tab page, the store, or no window left */ }
  await chrome.storage.session.set({ [ECO_WATER_NOTE]: note });
  chrome.action.setBadgeBackgroundColor({ color: '#22b866' });
  chrome.action.setBadgeText({ text: note.badge });
}
const ecoWaterIdle = () => ecoWaterTurn(async () => ecoWaterEnd(await ecoWaterSession()));

const ecoWaterStatus = () => ecoWaterTurn(async () => ({
  total: (await chrome.storage.local.get(ECO_WATER_KEY))[ECO_WATER_KEY]?.byKind ?? {},
}));

chrome.tabs.onRemoved.addListener((tabId) => ecoWaterLeft(tabId));
chrome.tabs.onUpdated.addListener((tabId, change) => { if (change.url) ecoWaterLeft(tabId, change.url); });
