"use strict";
// Pure helpers that read the per-platform / per-action counters from
// dailyUserStats / monthlyUserStats docs. Old docs (extension-only, written
// before the counters existed) lack them: whatever the counters do not
// account for is attributed to platform "EcoPrompt" and action "optimize".

const SLICE_KEYS = ["events", "tokensSaved", "originalTokens", "optimizedTokens"];
const LEGACY_PLATFORM = "EcoPrompt";
const LEGACY_ACTION = "optimize";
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

module.exports = { splitByPlatform, splitByAction, sliceForPlatform, emptySlice };
