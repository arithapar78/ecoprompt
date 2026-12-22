// lib/analytics-tracker.js
// Anonymous prompt optimization analytics — no prompt text is ever sent.
// OPT-IN: nothing is uploaded unless the user turned on "Share anonymous token counts"
// on the Settings page. Versions up to 10.1.3 switched the old key
// (ecoPromptAnalyticsConsent) on by themselves, so its value is not a choice the user
// made: it is ignored and removed.
console.log('[EcoPrompt Analytics] analytics-tracker.js loaded');

const ECO_ANALYTICS_ENDPOINT =
  "https://trackoptimizationevent-5rbyyypj3a-ue.a.run.app";

const ECO_ANALYTICS_KEYS = {
  USER_ID: "ecoPromptAnonymousUserId",
  CONSENT: "ecoPromptShareCounts",
  OLD_CONSENT: "ecoPromptAnalyticsConsent",
  LOCAL_EVENTS: "ecoPromptLocalOptimizationEvents"
};

async function ecoGetStorageValue(key) {
  const result = await chrome.storage.local.get(key);
  return result[key];
}

async function ecoSetStorageValue(key, value) {
  await chrome.storage.local.set({ [key]: value });
}

/** True only when the user turned sharing on. */
async function ecoGetShareConsent() {
  return (await ecoGetStorageValue(ECO_ANALYTICS_KEYS.CONSENT)) === true;
}

async function ecoSetShareConsent(on) {
  await ecoSetStorageValue(ECO_ANALYTICS_KEYS.CONSENT, on === true);
}

async function ecoGetOrCreateAnonymousUserId() {
  let userId = await ecoGetStorageValue(ECO_ANALYTICS_KEYS.USER_ID);

  if (userId) return userId;

  userId = `eco_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
  await ecoSetStorageValue(ECO_ANALYTICS_KEYS.USER_ID, userId);

  return userId;
}

async function ecoSaveEventLocally(event) {
  const existingEvents =
    (await ecoGetStorageValue(ECO_ANALYTICS_KEYS.LOCAL_EVENTS)) || [];

  existingEvents.push(event);

  const trimmedEvents = existingEvents.slice(-1000);

  await ecoSetStorageValue(ECO_ANALYTICS_KEYS.LOCAL_EVENTS, trimmedEvents);
}

async function ecoSendEventToDatabase(event) {
  if (!(await ecoGetShareConsent())) {
    console.log("[EcoPrompt Analytics] Skipped upload: consent is off");
    return { skipped: true };
  }

  const response = await fetch(ECO_ANALYTICS_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify(event)
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Analytics upload failed: ${response.status} ${text}`);
  }

  return response.json();
}

async function ecoTrackPromptOptimization({
  originalPrompt,
  optimizedPrompt,
  optimizationMode = "balanced",
  platform = "EcoPrompt",
  source = "prompt-generator-widget"
}) {
  const safeOriginalPrompt =
    typeof originalPrompt === "string" ? originalPrompt : "";

  const safeOptimizedPrompt =
    typeof optimizedPrompt === "string" ? optimizedPrompt : "";

  const userId = await ecoGetOrCreateAnonymousUserId();

  const now = new Date();
  const timestamp = now.toISOString();
  const date = timestamp.slice(0, 10);
  const month = timestamp.slice(0, 7);

  // Same numbers the popup shows: token-counter.js is the only counter.
  const {
    original: originalTokens,
    optimized: optimizedTokens,
    saved: tokensSaved
  } = getTokenStats(safeOriginalPrompt, safeOptimizedPrompt);

  const reductionPercent =
    originalTokens > 0
      ? Number(((tokensSaved / originalTokens) * 100).toFixed(2))
      : 0;

  const event = {
    userId,
    eventId: `evt_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`,

    timestamp,
    date,
    month,

    originalTokens,
    optimizedTokens,
    tokensSaved,
    reductionPercent,
    counterVersion: COUNTER_VERSION,

    originalCharacters: safeOriginalPrompt.length,
    optimizedCharacters: safeOptimizedPrompt.length,
    charactersSaved: Math.max(
      safeOriginalPrompt.length - safeOptimizedPrompt.length,
      0
    ),

    optimizationMode,
    platform,
    source,

    extensionVersion: chrome.runtime.getManifest().version
  };

  await ecoSaveEventLocally(event);

  console.log("[EcoPrompt Analytics] Event tracked:", event.eventId, `(${tokensSaved} tokens saved)`);

  try {
    const result = await ecoSendEventToDatabase(event);
    if (!result?.skipped) console.log("[EcoPrompt Analytics] Event sent:", event);
  } catch (error) {
    console.warn("[EcoPrompt Analytics] Saved locally but upload failed:", error);
  }

  return event;
}

chrome.storage.local.remove(ECO_ANALYTICS_KEYS.OLD_CONSENT);

window.ecoTrackPromptOptimization = ecoTrackPromptOptimization;
window.ecoGetShareConsent = ecoGetShareConsent;
window.ecoSetShareConsent = ecoSetShareConsent;
