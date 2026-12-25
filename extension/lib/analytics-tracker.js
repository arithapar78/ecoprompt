// lib/analytics-tracker.js
// Running total of tokens saved, and anonymous counts for people who opted in. Runs in the
// service worker only, so closing the popup or the widget cannot lose a count. It is given
// numbers and labels, never prompt text (lib/record-use.js). Follows
// desktop/src-tauri/src/telemetry.rs: same counting rules, same event, same retry.
//
// OPT-IN: nothing is queued or sent unless the user said yes to the current question
// (lib/consent.js). Versions up to 10.1.3 switched an older key on by themselves, so its
// value is not a choice the user made: it is ignored and removed.

const ECO_ANALYTICS_ENDPOINT = 'https://trackoptimizationevent-5rbyyypj3a-ue.a.run.app';

const ECO_USE = {
  USER_ID: 'ecoPromptAnonymousUserId',
  TOTALS: 'ecoPromptTotals',             // { tokensSaved, prompts }, kept on this computer
  QUEUE: 'ecoPromptShareQueue',          // events waiting to be sent
  SEEN: 'ecoPromptSeen',                 // storage.session: hashes of prompts already counted
  OLD_CONSENT: 'ecoPromptAnalyticsConsent',
  OLD_EVENTS: 'ecoPromptLocalOptimizationEvents',
};
const ECO_RETRY_ALARM = 'ecoShareRetry';
const ECO_RETRY_MIN = 15;
const ECO_QUEUE_CAP = 500;
const ECO_SEEN_CAP = 500;
const ECO_MAX_TOKENS = 99999;            // the server refuses more

/** Numbers and labels in, server event out. Null if the input is not something we count. */
function ecoBuildEvent(i, userId, now, version) {
  const labels = {
    'app/optimized': { source: 'prompt-generator-widget', action: 'optimize' },
    'widget/inserted': { source: 'widget', action: 'insert', insertOutcome: 'inserted' },
    'widget/copied': { source: 'widget', action: 'insert', insertOutcome: 'copied' },
  }[`${i.source}/${i.outcome}`];
  if (!labels || !(i.originalTokens > 0) || i.originalTokens > ECO_MAX_TOKENS || i.optimizedTokens > ECO_MAX_TOKENS) return null;

  const tokensSaved = Math.max(0, i.originalTokens - i.optimizedTokens);
  const timestamp = now.toISOString();
  return {
    userId,
    eventId: `evt_${now.getTime()}_${crypto.randomUUID().slice(0, 6)}`,
    timestamp,
    date: timestamp.slice(0, 10),
    month: timestamp.slice(0, 7),
    originalTokens: i.originalTokens,
    optimizedTokens: i.optimizedTokens,
    tokensSaved,
    reductionPercent: Number(((tokensSaved / i.originalTokens) * 100).toFixed(2)),
    counterVersion: COUNTER_VERSION,
    originalCharacters: i.originalChars,
    optimizedCharacters: i.optimizedChars,
    charactersSaved: Math.max(0, i.originalChars - i.optimizedChars),
    optimizationMode: 'balanced',
    platform: 'EcoPrompt',
    ...labels,
    extensionVersion: version,
  };
}

// One at a time: every step below reads storage and writes it back.
let ecoUseChain = Promise.resolve();
const ecoInTurn = (fn) => (ecoUseChain = ecoUseChain.then(fn, fn));

async function ecoReadTotals() {
  const s = await chrome.storage.local.get([ECO_USE.TOTALS, ECO_USE.OLD_EVENTS]);
  if (s[ECO_USE.TOTALS]) return s[ECO_USE.TOTALS];
  // Before 10.3.0 the extension kept a list of events instead of a total: carry it over.
  const old = s[ECO_USE.OLD_EVENTS] ?? [];
  return { tokensSaved: old.reduce((sum, e) => sum + (e.tokensSaved || 0), 0), prompts: old.length };
}

/** Count one use. The same prompt counts once until the browser restarts. */
function ecoTrackUse(input) {
  return ecoInTurn(async () => {
    const seen = (await chrome.storage.session.get(ECO_USE.SEEN))[ECO_USE.SEEN] ?? [];
    if (seen.includes(input.dedupeKey)) return { counted: false };
    await chrome.storage.session.set({ [ECO_USE.SEEN]: [...seen, input.dedupeKey].slice(-ECO_SEEN_CAP) });

    const totals = await ecoReadTotals();
    totals.tokensSaved += Math.max(0, input.originalTokens - input.optimizedTokens);
    totals.prompts += 1;
    await chrome.storage.local.set({ [ECO_USE.TOTALS]: totals });
    await chrome.storage.local.remove(ECO_USE.OLD_EVENTS);

    if (await ecoGetShareChoice() !== true) return { counted: true };
    const event = ecoBuildEvent(input, await ecoUserId(), new Date(), chrome.runtime.getManifest().version);
    if (event) {
      const queue = (await chrome.storage.local.get(ECO_USE.QUEUE))[ECO_USE.QUEUE] ?? [];
      await chrome.storage.local.set({ [ECO_USE.QUEUE]: [...queue, event].slice(-ECO_QUEUE_CAP) });
      await ecoSendQueue();
    }
    return { counted: true };
  });
}

/** The random ID exists only for people who share. */
async function ecoUserId() {
  const saved = (await chrome.storage.local.get(ECO_USE.USER_ID))[ECO_USE.USER_ID];
  if (saved) return saved;
  const id = `eco_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
  await chrome.storage.local.set({ [ECO_USE.USER_ID]: id });
  return id;
}

/** Send what is waiting, oldest first. Stops at the first failure and tries again later. */
async function ecoSendQueue() {
  let queue = (await chrome.storage.local.get(ECO_USE.QUEUE))[ECO_USE.QUEUE] ?? [];
  while (queue.length && await ecoGetShareChoice() === true) {
    let status = 0;
    try {
      status = (await fetch(ECO_ANALYTICS_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(queue[0]),
        signal: AbortSignal.timeout(10000),
      })).status;
    } catch (_) { /* offline */ }
    // 400, 413 and 422 mean the server will never take it: drop it.
    const done = (status >= 200 && status < 300) || [400, 413, 422].includes(status);
    if (!done) {
      chrome.alarms.create(ECO_RETRY_ALARM, { delayInMinutes: ECO_RETRY_MIN });
      return;
    }
    queue = queue.slice(1);
    await chrome.storage.local.set({ [ECO_USE.QUEUE]: queue });
  }
}

const ecoRetrySend = () => ecoInTurn(ecoSendQueue);

/** Sharing was turned off: forget what was waiting. */
const ecoDropQueue = () => ecoInTurn(() => chrome.storage.local.remove(ECO_USE.QUEUE));

const ecoResetUserId = () => ecoInTurn(() => chrome.storage.local.remove(ECO_USE.USER_ID));

const ecoUseStatus = () => ecoInTurn(async () => ({
  ...(await ecoReadTotals()),
  waiting: ((await chrome.storage.local.get(ECO_USE.QUEUE))[ECO_USE.QUEUE] ?? []).length,
}));

chrome.storage.local.remove(ECO_USE.OLD_CONSENT);
