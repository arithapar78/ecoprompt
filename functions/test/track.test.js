"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { validateEvent, buildCounters, bodyTooLarge, MAX_EVENTS_PER_USER_PER_DAY } = require("../validate");
const { createTrackHandler } = require("../track");
const { splitByPlatform, splitByAction, sliceForPlatform } = require("../stats");
const { createDb, FieldValue, mockRes } = require("./fakeFirestore");

// Exactly what extension/lib/analytics-tracker.js sends today.
const oldEvent = (over = {}) => ({
  userId: "eco_0123456789abcdef", eventId: "evt_1700000000000_a1b2c3",
  timestamp: "2026-12-01T10:00:00.000Z", date: "2026-12-01", month: "2026-12",
  originalTokens: 100, optimizedTokens: 60, tokensSaved: 40, reductionPercent: 40,
  originalCharacters: 400, optimizedCharacters: 240, charactersSaved: 160,
  optimizationMode: "balanced", platform: "EcoPrompt", source: "prompt-generator-widget",
  extensionVersion: "1.2.3", ...over
});
const desktopInsert = (over = {}) => oldEvent({
  eventId: "d1", platform: "desktop-mac", source: "menubar", action: "insert",
  insertOutcome: "inserted", appVersion: "0.1.5", extensionVersion: undefined, ...over
});

const run = async (db, body, extra = {}) => {
  const res = mockRes();
  await createTrackHandler({ db, FieldValue })({ method: "POST", headers: {}, body, ...extra }, res);
  return res;
};

test("old extension events validate unchanged, defaults for action", () => {
  const r = validateEvent(oldEvent());
  assert.equal(r.ok, true);
  assert.equal(r.event.action, "optimize");
  assert.equal(r.event.platform, "EcoPrompt");
  assert.equal(r.event.extensionVersion, "1.2.3");
});

test("minimal original-format event (no platform/source) accepted", () => {
  const e = oldEvent(); delete e.platform; delete e.source;
  assert.equal(validateEvent(e).ok, true);
});

test("new fields: allow-lists and length caps", () => {
  for (const p of ["desktop-mac", "desktop-windows", "desktop-linux", "ios", "android"]) {
    assert.equal(validateEvent(oldEvent({ platform: p })).ok, true, p);
  }
  for (const s of ["widget", "menubar"]) assert.equal(validateEvent(oldEvent({ source: s })).ok, true);
  assert.equal(validateEvent(oldEvent({ platform: "windows95" })).ok, false);
  assert.equal(validateEvent(oldEvent({ source: "x" })).ok, false);
  assert.equal(validateEvent(oldEvent({ action: "delete" })).ok, false);
  assert.equal(validateEvent(oldEvent({ action: "insert", insertOutcome: "pasted" })).ok, false);
  assert.equal(validateEvent(oldEvent({ insertOutcome: "copied" })).ok, false); // needs action insert
  assert.equal(validateEvent(oldEvent({ appVersion: "x".repeat(33) })).ok, false);
  assert.equal(validateEvent(oldEvent({ appVersion: "x".repeat(32) })).ok, true);
});

test("rejects bad ids, numbers, dates; drops unknown fields", () => {
  assert.equal(validateEvent(oldEvent({ eventId: "a/b" })).ok, false);
  assert.equal(validateEvent(oldEvent({ originalTokens: 1.5 })).ok, false);
  assert.equal(validateEvent(oldEvent({ originalTokens: 100000 })).ok, false);
  assert.equal(validateEvent(oldEvent({ tokensSaved: 101 })).ok, false);
  assert.equal(validateEvent(oldEvent({ month: "2026-11" })).ok, false);
  assert.equal(validateEvent(null).ok, false);
  const r = validateEvent(oldEvent({ prompt: "secret", __proto__x: 1 }));
  assert.equal("prompt" in r.event, false);
});

test("hyphenated platform keys produce nested counters (not dotted paths)", () => {
  const c = buildCounters(validateEvent(desktopInsert()).event, (n) => ({ inc: n }));
  assert.deepEqual(Object.keys(c.byPlatform), ["desktop-mac"]);
  assert.deepEqual(c.byAction.insert.tokensSaved, { inc: 40 });
  assert.deepEqual(c.byInsertOutcome.inserted, { events: { inc: 1 } });
});

test("body size: 4 KB limit", async () => {
  assert.equal(bodyTooLarge({ headers: {}, body: oldEvent() }), false);
  const big = oldEvent({ optimizationMode: "x".repeat(5000) });
  const db = createDb();
  const res = await run(db, big);
  assert.equal(res.statusCode, 413);
  assert.equal(db.store.size, 0);
  const res2 = await run(db, oldEvent(), { headers: { "content-length": "4097" } });
  assert.equal(res2.statusCode, 413);
});

test("non-POST -> 405, invalid -> 400", async () => {
  const db = createDb();
  const res = mockRes();
  await createTrackHandler({ db, FieldValue })({ method: "GET", headers: {}, body: {} }, res);
  assert.equal(res.statusCode, 405);
  assert.equal((await run(db, { nope: 1 })).statusCode, 400);
});

test("old-format event: one event doc, correct totals, counters", async () => {
  const db = createDb();
  const res = await run(db, oldEvent());
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.success, true);
  const d = db.store.get("dailyUserStats/eco_0123456789abcdef_2026-12-01");
  assert.equal(d.tokensSaved, 40);
  assert.equal(d.promptsOptimized, 1);
  assert.equal(d.eventCount, 1);
  assert.equal(d.byPlatform.EcoPrompt.tokensSaved, 40);
  assert.equal(d.byAction.optimize.events, 1);
  assert.ok(db.store.has("monthlyUserStats/eco_0123456789abcdef_2026-12"));
});

test("insert event e2e (fake db): counters, hyphen key, no promptsOptimized bump", async () => {
  const db = createDb();
  const res = await run(db, desktopInsert());
  assert.equal(res.statusCode, 200);
  assert.equal([...db.store.keys()].filter((k) => k.startsWith("optimizationEvents/")).length, 1);
  const d = db.store.get("dailyUserStats/eco_0123456789abcdef_2026-12-01");
  assert.equal(d.byPlatform["desktop-mac"].events, 1);
  assert.equal(d.byPlatform["desktop-mac"].tokensSaved, 40);
  assert.equal(d.byAction.insert.tokensSaved, 40);
  assert.equal(d.byInsertOutcome.inserted.events, 1);
  assert.equal(d.promptsOptimized, 0);
  assert.equal(d.tokensSaved, 40);
});

test("duplicate eventId: 200 duplicate:true, nothing changes", async () => {
  const db = createDb();
  await run(db, desktopInsert());
  const snapshot = JSON.stringify([...db.store.entries()]);
  const res = await run(db, desktopInsert({ tokensSaved: 99, originalTokens: 99 })); // same id, different payload
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.duplicate, true);
  assert.equal(JSON.stringify([...db.store.entries()]), snapshot);
});

test("createdAt set only when user doc is new", async () => {
  const db = createDb();
  await run(db, oldEvent({ eventId: "e1" }));
  const u1 = db.store.get("users/eco_0123456789abcdef");
  assert.equal(u1.createdAt, "SERVER_TS");
  u1.createdAt = "FIRST"; // sentinel: a later event must not touch it
  await run(db, oldEvent({ eventId: "e2" }));
  const u2 = db.store.get("users/eco_0123456789abcdef");
  assert.equal(u2.createdAt, "FIRST");
  assert.equal(u2.lastActiveAt, "SERVER_TS");
});

test("daily cap: 429 at limit, nothing written; other user/day unaffected", async () => {
  const db = createDb();
  const key = "dailyUserStats/eco_0123456789abcdef_2026-12-01";
  db.store.set(key, { eventCount: MAX_EVENTS_PER_USER_PER_DAY, tokensSaved: 5 });
  const res = await run(db, oldEvent({ eventId: "capped" }));
  assert.equal(res.statusCode, 429);
  assert.equal(db.store.has("optimizationEvents/capped"), false);
  assert.equal(db.store.get(key).tokensSaved, 5);
  assert.equal((await run(db, oldEvent({ eventId: "other", userId: "eco_other" }))).statusCode, 200);
  assert.equal((await run(db, oldEvent({ eventId: "nextday", date: "2026-12-02", month: "2026-12" }))).statusCode, 200);
  db.store.set(key, { eventCount: MAX_EVENTS_PER_USER_PER_DAY - 1 });
  assert.equal((await run(db, oldEvent({ eventId: "last" }))).statusCode, 200);
  assert.equal((await run(db, oldEvent({ eventId: "over" }))).statusCode, 429);
});

test("legacy daily doc without eventCount falls back to promptsOptimized for the cap", async () => {
  const db = createDb();
  db.store.set("dailyUserStats/eco_0123456789abcdef_2026-12-01", { promptsOptimized: 2000 });
  assert.equal((await run(db, oldEvent({ eventId: "z" }))).statusCode, 429);
});

test("stats: legacy docs fold into EcoPrompt/optimize; platform filter", () => {
  const legacy = { promptsOptimized: 3, tokensSaved: 30, originalTokens: 90, optimizedTokens: 60 };
  assert.equal(splitByPlatform(legacy).EcoPrompt.tokensSaved, 30);
  assert.equal(splitByAction(legacy).optimize.events, 3);
  const mixed = {
    eventCount: 5, promptsOptimized: 3, tokensSaved: 50, originalTokens: 100, optimizedTokens: 50,
    byPlatform: { "desktop-mac": { events: 2, tokensSaved: 20, originalTokens: 40, optimizedTokens: 20 } }
  };
  const sp = splitByPlatform(mixed);
  assert.equal(sp["desktop-mac"].tokensSaved, 20);
  assert.equal(sp.EcoPrompt.tokensSaved, 30);
  assert.equal(sliceForPlatform(mixed, "desktop-mac").tokensSaved, 20);
  assert.equal(sliceForPlatform(mixed, "ios").tokensSaved, 0);
  assert.equal(sliceForPlatform(mixed, "all").tokensSaved, 50);
  assert.equal(sliceForPlatform({}, "all").tokensSaved, 0);
});

test("counterVersion: present, missing (=1) and out of range", async () => {
  assert.equal(validateEvent(oldEvent({ counterVersion: 2 })).event.counterVersion, 2);
  assert.equal(validateEvent(oldEvent()).event.counterVersion, 1);          // old events still validate
  assert.equal(validateEvent(desktopInsert({ counterVersion: 10 })).ok, true);
  for (const bad of [0, 11, -1, 1.5, "2", null, NaN, [2]]) {
    assert.equal(validateEvent(oldEvent({ counterVersion: bad })).ok, false, String(bad));
  }
  const db = createDb();
  assert.equal((await run(db, oldEvent({ eventId: "cv1", counterVersion: 2 }))).statusCode, 200);
  assert.equal(db.store.get("optimizationEvents/cv1").counterVersion, 2);
  assert.equal((await run(db, oldEvent({ eventId: "cv2", counterVersion: 99 }))).statusCode, 400);
});
