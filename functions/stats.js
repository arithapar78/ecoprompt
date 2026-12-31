"use strict";
// Pure helpers that read the per-platform / per-action counters from
// dailyUserStats / monthlyUserStats docs. Old docs (extension-only, written
// before the counters existed) lack them: whatever the counters do not
// account for is attributed to platform "EcoPrompt" and action "optimize".

const SLICE_KEYS = ["events", "tokensSaved", "originalTokens", "optimizedTokens"];
const LEGACY_PLATFORM = "EcoPrompt";
const LEGACY_ACTION = "optimize";

// Estimates, the same as WH_PER_TOKEN and LITERS_WATER_PER_KWH in
// extension/lib/prompt-optimizer.js, so every EcoPrompt number agrees (tested).
const WH_PER_TOKEN = 0.000015; // for the AI to read one token
const LITERS_WATER_PER_KWH = 1.8;
function savingsEstimate(tokensSaved) {
  const wh = tokensSaved * WH_PER_TOKEN;
  return {
    estimatedEnergyWhSaved: parseFloat(wh.toFixed(4)),
    estimatedWaterMlSaved: parseFloat((wh * LITERS_WATER_PER_KWH).toFixed(4)) // liters per kWh = mL per Wh
  };
}

// Share of the original tokens that was cut, in percent with one decimal.
// Always from summed totals, never an average of percentages.
function reductionPercent(tokensSaved, originalTokens) {
  if (!(originalTokens > 0)) return 0;
  return parseFloat(((tokensSaved / originalTokens) * 100).toFixed(1));
}

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

function emptySlice() { return { events: 0, tokensSaved: 0, originalTokens: 0, optimizedTokens: 0 }; }

// -> { platform: slice } with the legacy remainder folded in.
function splitDoc(doc, groupKey, legacyName) {
  const out = {};
  const sum = emptySlice();
  const group = doc[groupKey] && typeof doc[groupKey] === "object" ? doc[groupKey] : {};
  for (const [name, s] of Object.entries(group)) {
    if (!s || typeof s !== "object") continue;
    const slice = {};
    for (const k of SLICE_KEYS) { slice[k] = num(s[k]); sum[k] += slice[k]; }
    out[name] = slice;
  }
  const total = {
    events: Math.max(num(doc.eventCount), num(doc.promptsOptimized)),
    tokensSaved: num(doc.tokensSaved),
    originalTokens: num(doc.originalTokens),
    optimizedTokens: num(doc.optimizedTokens)
  };
  const rest = emptySlice();
  let any = false;
  for (const k of SLICE_KEYS) { rest[k] = Math.max(total[k] - sum[k], 0); if (rest[k] > 0) any = true; }
  if (any) {
    const base = out[legacyName] || emptySlice();
    for (const k of SLICE_KEYS) base[k] += rest[k];
    out[legacyName] = base;
  }
  return out;
}

const splitByPlatform = (doc) => splitDoc(doc, "byPlatform", LEGACY_PLATFORM);
const splitByAction = (doc) => splitDoc(doc, "byAction", LEGACY_ACTION);

// Doc totals restricted to one platform (null/"all" => unfiltered).
function sliceForPlatform(doc, platform) {
  if (!platform || platform === "all") {
    return {
      events: Math.max(num(doc.eventCount), num(doc.promptsOptimized)),
      promptsOptimized: num(doc.promptsOptimized),
      tokensSaved: num(doc.tokensSaved),
      originalTokens: num(doc.originalTokens),
      optimizedTokens: num(doc.optimizedTokens)
    };
  }
  const s = splitByPlatform(doc)[platform] || emptySlice();
  return { ...s, promptsOptimized: s.events };
}

module.exports = { savingsEstimate, reductionPercent, splitByPlatform, splitByAction, sliceForPlatform, emptySlice };
