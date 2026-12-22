// The everyday comparisons must use the optimizer's own water figure and correct units.
// Run: node desktop/test/footprint.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LITERS_WATER_PER_KWH, powerComparison, savingsComparison } from '../src/footprint.js';

const vendored = readFileSync(new URL('../src/vendor/optimizer/prompt-optimizer.js', import.meta.url), 'utf8');
assert.equal(LITERS_WATER_PER_KWH, Number(vendored.match(/LITERS_WATER_PER_KWH\s*=\s*([\d.]+)/)[1]));

// 10 W for 24 h = 0.24 kWh = 0.432 L = 0.114 US gallons = 1.8 cups.
assert.deepEqual(powerComparison(10), {
  bulbs: 'Like 1.7 LED bulbs left on',
  water: 'A full day at this power: about 0.11 gallons of water (1.8 cups)',
});
assert.equal(powerComparison(6).bulbs, 'Like 1 LED bulb left on');

const saved = (tokens) => savingsComparison({ energySavedWh: tokens * 0.001, waterSavedLiters: tokens * 1.8e-6 });
assert.equal(saved(0), null);
// 1 token = 0.001 Wh = 0.6 s of a 6 W bulb, 0.0018 mL.
assert.deepEqual(saved(1), {
  headline: 'You saved 0.001 Wh of electricity and 0.0018 mL of water',
  detail: 'Estimate: under a second of LED light, under 1 water drop',
});
assert.deepEqual(saved(30), {
  headline: 'You saved 0.03 Wh of electricity and 0.054 mL of water',
  detail: 'Estimate: 18 seconds of LED light, about 1 water drop',
});
assert.equal(saved(1000).detail, 'Estimate: 10 minutes of LED light, about 36 water drops');
console.log('footprint OK: comparisons match the optimizer figures');
