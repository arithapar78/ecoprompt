"use strict";
// Pure validation + limits for trackOptimizationEvent. No Firebase imports,
// so it can be unit tested with plain node. No prompt text ever passes here.

const MAX_BODY_BYTES = 4096;
const MAX_EVENTS_PER_USER_PER_DAY = 2000;
const MAX_TOKENS = 100000; // exclusive, same as the original function

// Existing extension values: platform 'EcoPrompt', source 'prompt-generator-widget'
// (extension/lib/optimizer-ui.js). 'unknown' is the default when absent.
const PLATFORMS = Object.freeze([
  "EcoPrompt", "unknown",
  "desktop-mac", "desktop-windows", "desktop-linux", "ios", "android"
]);
const SOURCES = Object.freeze(["prompt-generator-widget", "unknown", "widget", "menubar"]);
const ACTIONS = Object.freeze(["optimize", "insert"]);
const INSERT_OUTCOMES = Object.freeze(["inserted", "copied"]);

const DEFAULT_PLATFORM = "unknown";
const DEFAULT_SOURCE = "unknown";
const DEFAULT_ACTION = "optimize";

const ID_RE = /^[A-Za-z0-9_-]{1,128}$/; // safe Firestore doc id, no '/'
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_RE = /^\d{4}-\d{2}$/;
const MAX_STR = 32;
// counterVersion: which token estimate produced the counts. Missing = 1 (old estimate).
const DEFAULT_COUNTER_VERSION = 1;
const MAX_CHARS = 10000000;

const isInt = (v, max) => Number.isInteger(v) && v >= 0 && v < max;

function bodyTooLarge(req) {
  const len = Number(req && req.headers && req.headers["content-length"]);
  if (Number.isFinite(len) && len > MAX_BODY_BYTES) return true;
  if (req && req.rawBody && req.rawBody.length > MAX_BODY_BYTES) return true;
  try {
    return Buffer.byteLength(JSON.stringify(req.body === undefined ? "" : req.body)) > MAX_BODY_BYTES;
  } catch (_) {
    return true;
  }
}

// Returns { ok:true, event } with a whitelisted, normalized event
// (unknown fields dropped), or { ok:false, error }.
function validateEvent(data) {
  const bad = (error) => ({ ok: false, error });
  if (!data || typeof data !== "object" || Array.isArray(data)) return bad("Invalid metric event");

  if (typeof data.userId !== "string" || !ID_RE.test(data.userId)) return bad("Invalid userId");
  if (typeof data.eventId !== "string" || !ID_RE.test(data.eventId)) return bad("Invalid eventId");
  if (typeof data.timestamp !== "string" || Number.isNaN(Date.parse(data.timestamp)) || data.timestamp.length > 40) {
    return bad("Invalid timestamp");
  }
  if (typeof data.date !== "string" || !DATE_RE.test(data.date)) return bad("Invalid date");
  if (typeof data.month !== "string" || !MONTH_RE.test(data.month) || data.date.slice(0, 7) !== data.month) {
    return bad("Invalid month");
  }
  for (const k of ["originalTokens", "optimizedTokens", "tokensSaved"]) {
    if (!isInt(data[k], MAX_TOKENS)) return bad(`Invalid ${k}`);
  }
  if (data.tokensSaved > data.originalTokens) return bad("Invalid tokensSaved");

  const event = {
    userId: data.userId,
    eventId: data.eventId,
    timestamp: data.timestamp,
    date: data.date,
    month: data.month,
    originalTokens: data.originalTokens,
    optimizedTokens: data.optimizedTokens,
    tokensSaved: data.tokensSaved
  };

  if (data.reductionPercent !== undefined) {
    if (typeof data.reductionPercent !== "number" || !(data.reductionPercent >= 0 && data.reductionPercent <= 100)) {
      return bad("Invalid reductionPercent");
    }
    event.reductionPercent = data.reductionPercent;
  }
  for (const k of ["originalCharacters", "optimizedCharacters", "charactersSaved"]) {
    if (data[k] !== undefined) {
      if (!isInt(data[k], MAX_CHARS)) return bad(`Invalid ${k}`);
      event[k] = data[k];
    }
  }
  for (const k of ["optimizationMode", "extensionVersion", "appVersion"]) {
    if (data[k] !== undefined) {
      if (typeof data[k] !== "string" || data[k].length > MAX_STR) return bad(`Invalid ${k}`);
      event[k] = data[k];
    }
  }

  if (data.counterVersion === undefined) {
    event.counterVersion = DEFAULT_COUNTER_VERSION;
  } else if (!Number.isInteger(data.counterVersion) || data.counterVersion < 1 || data.counterVersion > 10) {
    return bad("Invalid counterVersion");
  } else {
    event.counterVersion = data.counterVersion;
  }

  const listed = (key, allowed, dflt) => {
    if (data[key] === undefined) return dflt;
    return typeof data[key] === "string" && allowed.includes(data[key]) ? data[key] : null;
  };
  const platform = listed("platform", PLATFORMS, DEFAULT_PLATFORM);
  if (platform === null) return bad("Invalid platform");
  const source = listed("source", SOURCES, DEFAULT_SOURCE);
  if (source === null) return bad("Invalid source");
  const action = listed("action", ACTIONS, DEFAULT_ACTION);
  if (action === null) return bad("Invalid action");
  event.platform = platform;
  event.source = source;
  event.action = action;

  if (data.insertOutcome !== undefined) {
    if (typeof data.insertOutcome !== "string" || !INSERT_OUTCOMES.includes(data.insertOutcome)) {
      return bad("Invalid insertOutcome");
    }
    if (action !== "insert") return bad("insertOutcome requires action insert");
    event.insertOutcome = data.insertOutcome;
  }
  return { ok: true, event };
}

// Nested counter object, merged with set(..., {merge:true}). Keys are plain
// object keys (allow-listed, may contain '-'), never dotted field paths, so
// hyphens are safe. inc(n) is FieldValue.increment.
function buildCounters(event, inc) {
  const slice = () => ({
    events: inc(1),
    tokensSaved: inc(event.tokensSaved),
    originalTokens: inc(event.originalTokens),
    optimizedTokens: inc(event.optimizedTokens)
  });
  const out = {
    byPlatform: { [event.platform]: slice() },
    byAction: { [event.action]: slice() }
  };
  if (event.insertOutcome) out.byInsertOutcome = { [event.insertOutcome]: { events: inc(1) } };
  return out;
}

module.exports = {
  MAX_BODY_BYTES, MAX_EVENTS_PER_USER_PER_DAY, PLATFORMS, SOURCES, ACTIONS, INSERT_OUTCOMES,
  bodyTooLarge, validateEvent, buildCounters
};
