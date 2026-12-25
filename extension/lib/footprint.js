// lib/footprint.js
// Everyday comparisons for power and savings, in the same words as the desktop app.
// A copy of desktop/src/footprint.js as a classic script (test/desktop-parity.js compares
// their output): change both. Display only, and everything here is an estimate.
(function () {

// Same figure as LITERS_WATER_PER_KWH in the vendored optimizer.
const LITERS_WATER_PER_KWH = 1.8;
const LED_BULB_W = 6;            // same bulb as the extension's comparison
const LITERS_PER_GALLON = 3.785;        // US
const CUPS_PER_GALLON = 16;
const ML_PER_DROP = 0.05;

// Two significant digits, no trailing zeros or exponents: 0.02, 0.0018, 1.7, 34.
const short = (n) => (n >= 10 ? Math.round(n) : Number(n.toPrecision(2))).toString();
const count = (n, one, many = `${one}s`) => `${n} ${n === '1' ? one : many}`;

/** Watts are a rate, so water needs a time span: 24 hours at this power.
 *  `serverLitersPerHour` (extension only) is the AI provider's own water use. */
function powerComparison(watts, serverLitersPerHour = 0) {
  const gallons = (((watts * 24) / 1000) * LITERS_WATER_PER_KWH + serverLitersPerHour * 24) / LITERS_PER_GALLON;
  return {
    bulbs: `Like ${count(short(watts / LED_BULB_W), 'LED bulb')} left on`,
    water: `A full day at this power: about ${short(gallons)} gallons of water (${count(short(gallons * CUPS_PER_GALLON), 'cup')})`,
  };
}

function bulbTime(wh) {
  const seconds = (wh / LED_BULB_W) * 3600;
  if (seconds < 1) return 'under a second';
  if (seconds < 90) return count(short(seconds), 'second');
  if (seconds < 5400) return count(short(seconds / 60), 'minute');
  return count(short(seconds / 3600), 'hour');
}

function drops(ml) {
  const n = ml / ML_PER_DROP;
  return n < 1 ? 'under 1 water drop' : `about ${count(short(Math.round(n)), 'water drop')}`;
}

/** What one optimize saved, or null when nothing was cut. */
function savingsComparison({ energySavedWh, waterSavedLiters }) {
  if (!(energySavedWh > 0)) return null;
  const ml = waterSavedLiters * 1000;
  return {
    headline: `You saved ${short(energySavedWh)} Wh of electricity and ${short(ml)} mL of water`,
    detail: `Estimate: ${bulbTime(energySavedWh)} of LED light, ${drops(ml)}`,
  };
}

/** Fill a `.saved-note` element (a <b> and a <span>); hides it when nothing was saved. */
function showSavings(el, savings) {
  const c = savingsComparison(savings);
  el.hidden = !c;
  el.querySelector('b').textContent = c?.headline ?? '';
  el.querySelector('span').textContent = c?.detail ?? '';
}

window.EcoFootprint = { LITERS_WATER_PER_KWH, powerComparison, showSavings };
})();
