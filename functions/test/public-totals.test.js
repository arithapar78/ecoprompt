"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createPublicTotalsHandler, CACHE_MS } = require("../public-totals");
const { savingsEstimate } = require("../stats");
const { mockRes } = require("./fakeFirestore");

const NOW = Date.parse("2026-12-25T12:00:00Z");
const slice = (events, originalTokens, tokensSaved) => ({ events, tokensSaved, originalTokens, optimizedTokens: originalTokens - tokensSaved });
const doc = (userId, when, events, originalTokens, tokensSaved, over = {}) => ({
  userId, ...when, eventCount: events, promptsOptimized: events,
  originalTokens, optimizedTokens: originalTokens - tokensSaved, tokensSaved, ...over
});
const dec = { month: "2026-12" };
const store = {
  monthlyUserStats: [
    // Written before the event counter existed.
    { userId: "eco_secret_a", month: "2026-10", promptsOptimized: 3, originalTokens: 300, optimizedTokens: 200, tokensSaved: 100 },
    doc("eco_secret_a", dec, 1, 100, 50),
    // Two of these five were inserts.
    doc("eco_secret_b", dec, 5, 700, 300, {
      promptsOptimized: 3,
      byPlatform: { "desktop-mac": slice(5, 700, 300) },
      byAction: { optimize: slice(3, 400, 200), insert: slice(2, 300, 100) }
    }),
    doc("eco_secret_c", dec, 1, 100, 50),
    doc("eco_secret_d", { month: "2099-01" }, 1, 100, 0)
  ],
  dailyUserStats: [
    ...["a", "b", "c"].map((u) => doc(`eco_secret_${u}`, { date: "2026-12-24" }, 1, 100, 10)),
    ...["a", "b"].map((u) => doc(`eco_secret_${u}`, { date: "2026-12-25" }, 1, 100, 10)),
    // The third person saved nothing, so this day still shows only two people.
    doc("eco_secret_c", { date: "2026-12-25" }, 1, 100, 0),
    ...["a", "b", "c"].map((u) => doc(`eco_secret_${u}`, { date: "2026-10-01" }, 1, 100, 10)),
    ...["a", "b", "c"].map((u) => doc(`eco_secret_${u}`, { date: "2099-01-01" }, 1, 100, 10))
  ]
};

function fakeDb(state = {}) {
  state.reads = 0;
  const query = (rows) => ({
    where: (key, op, value) => query(rows.filter((r) => (op === ">=" ? r[key] >= value : r[key] <= value))),
    async get() {
      state.reads++;
      if (state.fail) throw new Error("down");
      return { docs: rows.map((d) => ({ data: () => d })) };
    }
  });
  return { collection: (name) => query(store[name]) };
}
const handlerFor = (state, now = () => NOW) => createPublicTotalsHandler({ db: fakeDb(state), now });
const call = async (handler, method = "GET") => {
  const res = mockRes();
  res.headers = {};
  res.set = (k, v) => { res.headers[k] = v; return res; };
  await handler({ method, headers: {}, query: {} }, res);
  return res;
};

test("returns combined numbers without a key, and only groups of 3 people or more", async () => {
  const res = await call(handlerFor());
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, {
    prompts: 11, originalTokens: 1300, tokensSaved: 500,
    estimatedEnergyWhSaved: 0.0075, estimatedWaterMlSaved: 0.0135,
    minPeople: 3,
    days: [{ name: "2026-12-24", prompts: 3, tokensSaved: 30 }],
    months: [{ name: "2026-12", prompts: 7, tokensSaved: 400 }],
    platforms: [], // the extension has two people, the Mac app one
    actions: [{ name: "optimize", prompts: 8, tokensSaved: 400 }]
  });
  assert.doesNotMatch(JSON.stringify(res.body), /secret|2099/);
  assert.match(res.headers["Cache-Control"], /max-age=3600/);
});

test("reads the database once an hour, also for visitors at the same moment", async () => {
  const state = {};
  let clock = NOW;
  const handler = handlerFor(state, () => clock);
  await Promise.all([call(handler), call(handler)]);
  clock = NOW + CACHE_MS - 1;
  await call(handler);
  assert.equal(state.reads, 2);
  clock = NOW + CACHE_MS;
  await call(handler);
  assert.equal(state.reads, 4);
});

test("a failed read is a 500 without details, and is not cached", async () => {
  const state = { fail: true };
  const handler = handlerFor(state);
  const log = console.error;
  console.error = () => {};
  const res = await call(handler);
  console.error = log;
  assert.equal(res.statusCode, 500);
  assert.deepEqual(res.body, { error: "Internal server error" });
  assert.equal(res.headers["Cache-Control"], undefined);
  state.fail = false;
  assert.equal((await call(handler)).statusCode, 200);
});

test("only GET", async () => {
  assert.equal((await call(handlerFor(), "POST")).statusCode, 405);
});

test("energy and water per token match the optimizer in the apps", () => {
  const src = fs.readFileSync(path.join(__dirname, "../../extension/lib/prompt-optimizer.js"), "utf8");
  const constant = (name) => Number(src.match(new RegExp(`const ${name}\\s*=\\s*([\\d.]+)`))[1]);
  const wh = 1e6 * constant("WH_PER_TOKEN");
  assert.deepEqual(savingsEstimate(1e6), {
    estimatedEnergyWhSaved: wh,
    estimatedWaterMlSaved: wh * constant("LITERS_WATER_PER_KWH")
  });
});
