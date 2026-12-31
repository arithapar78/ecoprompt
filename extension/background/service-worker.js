// background/service-worker.js
// Role: receive metrics from content scripts, store latest per tab, persist watt history.
// Also detects AI sites and folds backend AI energy into the total watt reading.

importScripts(
  '../lib/energy-estimator.js',
  '../lib/storage.js',
  '../lib/ai-energy-database.js',
  '../lib/token-counter.js',
  '../lib/consent.js',
  '../lib/analytics-tracker.js',
  '../lib/water-saved.js',
  '../lib/water-ledger.js',
);

// ── State ──────────────────────────────────────────────────────────────────

// tabMetrics maps tabId -> latest raw metrics from content script (in-memory)
const tabMetrics = {};

// tabAI maps tabId -> { detection result, watts, modelKey } (in-memory)
const tabAI = {};

// tabTotalWatts maps tabId -> last computed totalWatts (frontend + backend AI)
const tabTotalWatts = {};

// Track when each tab was first seen so we can estimate session duration
const tabStartTime = {};

// tabInfo maps tabId -> { url, title }, kept fresh from tab events so the
// message path never has to await chrome.tabs.get. That call was made on every
// single PAGE_METRICS message; it is now a cache-miss fallback only.
const tabInfo = {};

const aiManager = new AIEnergyManager();

// ── Storage flush scheduling ───────────────────────────────────────────────
// History lives in memory + storage.session and is written through to
// storage.local on this alarm (see lib/storage.js). onSuspend catches the
// worker being torn down between alarms.

chrome.alarms.create(FLUSH_ALARM, { periodInMinutes: FLUSH_PERIOD_MIN });

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === FLUSH_ALARM) flushToLocal();
  if (alarm.name === ECO_RETRY_ALARM) ecoRetrySend();
  if (alarm.name === ECO_WATER_ALARM) ecoWaterIdle();
});

chrome.runtime.onSuspend.addListener(() => {
  flushToLocal();
});

// ── Energy estimates on or off ─────────────────────────────────────────────
// Nothing about the user's pages is looked at or kept until they say yes (see
// lib/consent.js). The content script checks the same key; this is the second lock.

let energyOn = false;
const energyReady = chrome.storage.local.get('ecoPromptEnergy')
  .then((s) => { energyOn = s.ecoPromptEnergy === true; });

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes[ECO_SHARE_KEY]?.newValue === false) ecoDropQueue();
  if (area !== 'local' || !changes.ecoPromptEnergy) return;
  energyOn = changes.ecoPromptEnergy.newValue === true;
  if (!energyOn) {
    for (const map of [tabMetrics, tabAI, tabTotalWatts, tabInfo]) {
      for (const id of Object.keys(map)) delete map[id];
    }
  }
});

// First install: open the full page, where the questions appear.
chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === 'install') chrome.runtime.openOptionsPage();
  // After an update the icon says NEW until the page with the "What's new" window is opened.
  if (reason === 'update') chrome.action.setBadgeText({ text: 'NEW' });
});

// ── Tab metadata cache ─────────────────────────────────────────────────────

// Only pages the user is on: background tabs are never kept, matching what the
// question and Settings say. An old entry goes when its background tab changes.
function cacheTab(tab) {
  if (!energyOn || !tab || tab.id == null) return;
  if (!tab.active) {
    delete tabInfo[tab.id];
    return;
  }
  tabInfo[tab.id] = { url: tab.url, title: tab.title };
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url || changeInfo.title || changeInfo.status === 'complete') {
    cacheTab(tab);
  }
});

chrome.tabs.onActivated.addListener(({ tabId }) => {
  chrome.tabs.get(tabId).then(cacheTab).catch(() => {});
});

/** Cached {url, title} for a tab, falling back to a live lookup on a miss. */
async function getTabInfo(tabId) {
  const cached = tabInfo[tabId];
  if (cached && cached.url) return cached;
  try {
    const tab = await chrome.tabs.get(tabId);
    cacheTab(tab);
    return { url: tab.url, title: tab.title };
  } catch (_) {
    return null;
  }
}

// ── Helpers ────────────────────────────────────────────────────────────────

/** Hostname without a leading "www.", used to label non-AI sites in history. */
function siteLabelFor(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch (_) {
    return null;
  }
}

/**
 * Look up the tab's URL and title, run AI detection, and return the backend
 * energy/water/carbon for that tab. Returns zeros (and the bare hostname as
 * `site`) if it is not a known AI site.
 *
 * @param {number} tabId
 * @returns {Promise<{ aiWatts: number, aiWaterLPerHr: number, aiCo2GPerHr: number,
 *                     modelKey: string|null, modelName: string|null,
 *                     platform: string|null, site: string|null }>}
 */
async function resolveAIWatts(tabId) {
  const none = {
    aiWatts: 0, aiWaterLPerHr: 0, aiCo2GPerHr: 0,
    modelKey: null, modelName: null, platform: null, site: null,
  };

  const tab = await getTabInfo(tabId);
  if (!tab) return none;

  const site = siteLabelFor(tab.url);

  // Run detection using URL + page title (no DOM access needed)
  const detection = aiManager.detectAIModel(tab.url, tab.title);
  if (!detection) return { ...none, site };

  // Duration since the tab was first seen in this session
  const startTime  = tabStartTime[tabId] || Date.now();
  const durationMs = Date.now() - startTime;

  // Compute energy; convert a single query's cost to watts (not the session total,
  // which would spike on first tick and decay to near-zero after a long session).
  const { queries, energyWh } = aiManager.computeEnergy(detection.modelKey, durationMs);
  const perQueryWh = energyWh / Math.max(1, queries);
  const aiWatts = aiManager.energyToWatts(perQueryWh, durationMs);

  // Water and carbon come from the same per-query figure, scaled by the
  // provider's datacenter multipliers.
  const { waterLPerHr, co2GPerHr } = aiManager.hourlyFootprint(detection.modelKey);

  aiManager.updateTabUsage(tabId, {
    modelKey: detection.modelKey,
    queries,
    energyWh,
  });

  return {
    aiWatts,
    aiWaterLPerHr: waterLPerHr,
    aiCo2GPerHr:   co2GPerHr,
    modelKey:  detection.modelKey,
    modelName: detection.model?.name ?? null,
    platform:  detection.platform,
    // Prefer the platform name ("openai") over the raw host for AI sites, so
    // chatgpt.com and chat.openai.com share one series in the history chart.
    site: detection.platform,
  };
}

// ── Message handler ────────────────────────────────────────────────────────

/** Turn one page report into watts and, for the tab in use, a history entry. */
function recordMetrics(message, sender) {
  const tabId = sender.tab.id;

  // Record first-seen time for duration estimation
  if (!tabStartTime[tabId]) tabStartTime[tabId] = Date.now();

  tabMetrics[tabId] = message.metrics;

  // Compute frontend watts, then fold in AI backend watts asynchronously.
  const frontendWatts = estimateWatts(message.metrics);

  resolveAIWatts(tabId).then((ai) => {
    const totalWatts = frontendWatts + ai.aiWatts;

    // Cache for GET_METRICS on every tab, so the popup works wherever it opens.
    tabAI[tabId] = {
      aiWatts:       ai.aiWatts,
      aiWaterLPerHr: ai.aiWaterLPerHr,
      aiCo2GPerHr:   ai.aiCo2GPerHr,
      frontendWatts,
      modelKey:  ai.modelKey,
      modelName: ai.modelName,
      platform:  ai.platform,
    };
    tabTotalWatts[tabId] = totalWatts;

    // Persist only the tab the user is actually looking at. Writing history
    // for every open tab would interleave unrelated sites into one series.
    // The content script already gates on visibility, but it allows a
    // 60 s "recently visible" grace window, so the focus check still matters.
    // appendWatts only touches memory + storage.session; the write through to
    // storage.local happens on the flush alarm.
    if (sender.tab.active) {
      chrome.windows.get(sender.tab.windowId)
        .then((win) => {
          if (win.focused) appendWatts(totalWatts, ai.site);
        })
        .catch(() => {});
    }
  });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {

  // Content script pushes page metrics.
  if (message.type === 'PAGE_METRICS' && sender.tab?.id != null) {
    // Wait for the saved choice: this message may be what woke the worker.
    energyReady.then(() => { if (energyOn) recordMetrics(message, sender); });
    sendResponse({ ok: true });
  }

  // Popup requests the latest metrics for a given tab.
  if (message.type === 'GET_METRICS') {
    const metrics     = tabMetrics[message.tabId] ?? null;
    const ai          = tabAI[message.tabId] ?? null;
    const totalWatts  = tabTotalWatts[message.tabId] ?? null;
    sendResponse({ metrics, ai, totalWatts });
  }

  // Optimize or a widget Insert: numbers and labels only.
  if (message.type === 'RECORD_USE') {
    ecoTrackUse(message.input).then(sendResponse);
    return true;
  }

  // Work the AI did not have to do: numbers per kind (lib/water-ledger.js).
  if (message.type === 'SAVE_WATER') {
    ecoWaterAdd(message, sender.tab).then(() => sendResponse({ ok: true }));
    return true;
  }
  if (message.type === 'GET_WATER') {
    ecoWaterStatus().then(sendResponse);
    return true;
  }

  if (message.type === 'GET_USE_STATUS') {
    ecoUseStatus().then(sendResponse);
    return true;
  }

  if (message.type === 'RESET_USER_ID') {
    ecoResetUserId().then(() => sendResponse({ ok: true }));
    return true;
  }

  // Energy tab requests full history.
  if (message.type === 'GET_HISTORY') {
    readHistory().then((history) => sendResponse({ history }));
    return true; // keep channel open for async response
  }

  // Energy tab requests the daily rollup (Week view).
  if (message.type === 'GET_DAILY') {
    readDaily().then((daily) => sendResponse({ daily }));
    return true;
  }

  // Energy tab requests history to be cleared.
  if (message.type === 'CLEAR_HISTORY') {
    clearHistory().then(() => sendResponse({ ok: true }));
    return true;
  }
});

// ── Tab lifecycle ──────────────────────────────────────────────────────────

chrome.tabs.onRemoved.addListener((tabId) => {
  delete tabMetrics[tabId];
  delete tabAI[tabId];
  delete tabTotalWatts[tabId];
  delete tabStartTime[tabId];
  delete tabInfo[tabId];
  aiManager.removeTab(tabId);
});
