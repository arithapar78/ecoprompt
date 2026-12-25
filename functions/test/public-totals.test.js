"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createPublicTotalsHandler, CACHE_MS } = require("../public-totals");
const { savingsEstimate } = require("../stats");
const { mockRes } = require("./fakeFirestore");

const docs = [
  // Written before the event counter existed.
  { userId: "eco_secret_a", month: "2026-10", promptsOptimized: 3, originalTokens: 300, optimizedTokens: 200, tokensSaved: 100 },
  // Two of these five were inserts.
  { userId: "eco_secret_b", month: "2026-12", eventCount: 5, promptsOptimized: 3, originalTokens: 700, optimizedTokens: 300, tokensSaved: 400,
    byPlatform: { "desktop-mac": { events: 5, tokensSaved: 400, originalTokens: 700, optimizedTokens: 300 } } }
];

function fakeDb(state = {}) {
  state.reads = 0;
  return {
    collection: (name) => ({
      async get() {
        assert.equal(name, "monthlyUserStats");
        state.reads++;
        if (state.fail) throw new Error("down");
        return { docs: docs.map((d) => ({ data: () => d })) };
      }
    })
  };
}
const call = async (handler, method = "GET") => {
  const res = mockRes();
  res.headers = {};
  res.set = (k, v) => { res.headers[k] = v; return res; };
  await handler({ method, headers: {}, query: {} }, res);
  return res;
};

test("returns combined totals and nothing else, without a key", async () => {
  const res = await call(createPublicTotalsHandler({ db: fakeDb() }));
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, {
    prompts: 8, originalTokens: 1000, tokensSaved: 500,
    estimatedEnergyWhSaved: 0.5, estimatedWaterMlSaved: 0.9
  });
  assert.match(res.headers["Cache-Control"], /max-age=3600/);
});

test("reads the database once an hour, also for visitors at the same moment", async () => {
  const state = {};
  let clock = 0;
  const handler = createPublicTotalsHandler({ db: fakeDb(state), now: () => clock });
  await Promise.all([call(handler), call(handler)]);
  clock = CACHE_MS - 1;
  await call(handler);
  assert.equal(state.reads, 1);
  clock = CACHE_MS;
  await call(handler);
  assert.equal(state.reads, 2);
});

test("a failed read is a 500 without details, and is not cached", async () => {
  const state = { fail: true };
  const handler = createPublicTotalsHandler({ db: fakeDb(state) });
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
  assert.equal((await call(createPublicTotalsHandler({ db: fakeDb() }), "POST")).statusCode, 405);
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
