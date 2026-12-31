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

const WH_PER_TOKEN = Number(vendored.match(/WH_PER_TOKEN\s*=\s*([\d.]+)/)[1]);
assert.equal(WH_PER_TOKEN, 0.000015); // a token the AI reads, not one it writes
const saved = (tokens) => savingsComparison({ energySavedWh: tokens * WH_PER_TOKEN, waterSavedLiters: tokens * WH_PER_TOKEN * 0.0018 });
assert.equal(saved(0), null);
// Tiny numbers stay plain decimals: no exponent, and not rounded up to look bigger.
assert.deepEqual(saved(1), {
  headline: 'You saved 0.000015 Wh of electricity and 0.000027 mL of water',
  detail: 'Estimate: under a second of LED light, under 1 water drop',
});
assert.deepEqual(saved(30), {
  headline: 'You saved 0.00045 Wh of electricity and 0.00081 mL of water',
  detail: 'Estimate: under a second of LED light, under 1 water drop',
});
assert.equal(saved(100000).detail, 'Estimate: 15 minutes of LED light, about 54 water drops');
console.log('footprint OK: comparisons match the optimizer figures');
