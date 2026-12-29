"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { reductionPercent, sliceForPlatform } = require("../stats");

test("reductionPercent: 400 of 1000 is 40", () => {
  assert.equal(reductionPercent(400, 1000), 40);
});

test("reductionPercent: 410 of 1100 is 37.3, rounded to one decimal", () => {
  assert.equal(reductionPercent(410, 1100), 37.3);
});

test("reductionPercent: 0 of 0 is 0", () => {
  assert.equal(reductionPercent(0, 0), 0);
});

test("a platform-filtered slice gives that platform's own percentage", () => {
  const doc = {
    eventCount: 2, promptsOptimized: 2, originalTokens: 1100, optimizedTokens: 690, tokensSaved: 410,
    byPlatform: {
      EcoPrompt: { events: 1, originalTokens: 1000, optimizedTokens: 600, tokensSaved: 400 },
      "desktop-mac": { events: 1, originalTokens: 100, optimizedTokens: 90, tokensSaved: 10 }
    }
  };
  const percent = (platform) => {
    const s = sliceForPlatform(doc, platform);
    return reductionPercent(s.tokensSaved, s.originalTokens);
  };
  assert.equal(percent("EcoPrompt"), 40);
  assert.equal(percent("desktop-mac"), 10);
  assert.equal(percent(null), 37.3);
});
