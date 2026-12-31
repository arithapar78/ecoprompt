// lib/local-answer.js
// "Answer without AI": plain sums and unit conversions, worked out on this computer.
// The desktop app vendors this file unchanged (npm run sync:optimizer).
// Strict on purpose: a wrong answer is worse than none, so anything that is not clearly a sum
// or a conversion gives null and the prompt goes on as usual. Never uses eval.
(function () {

const NUM = '-?\\d[\\d,]*(?:\\.\\d+)?|-?\\.\\d+';
const LEAD = /^(?:please\s+)?(?:(?:can|could) you\s+(?:please\s+)?)?(?:what['’]?s|what is|what does|calculate|compute|work out|how much is|solve)\s+/i;
const toNum = (s) => Number(s.replace(/,/g, ''));
// 1,000 and 12,345.6 are numbers; 1,2,3 is a list.
const goodCommas = (s) => (s.match(/\d[\d,]*/g) || []).every((n) => !n.includes(',') || /^\d{1,3}(,\d{3})+$/.test(n));

function show(n) {
  if (!Number.isFinite(n) || Math.abs(n) > Number.MAX_SAFE_INTEGER) return null;
  const clean = Number(n.toPrecision(12));
  const shown = Math.abs(clean) >= 1 || clean === 0 ? Number(clean.toFixed(4)) : Number(clean.toPrecision(4));
  const text = shown.toLocaleString('en-US', { maximumFractionDigits: 12 });
  return { text, exact: shown === clean };
}

// ── Sums ─────────────────────────────────────────────────────────────────────

/** + - * / ^ and brackets, with the usual order. Throws on anything else. */
function evaluate(src) {
  const t = src.match(/\d[\d,]*(?:\.\d+)?|\.\d+|[-+*/^()]/g) || [];
  if (t.join('') !== src.replace(/\s+/g, '')) throw new Error('not a sum');
  let i = 0;
  const sum = () => { let v = product(); while (t[i] === '+' || t[i] === '-') v = t[i++] === '+' ? v + product() : v - product(); return v; };
  const product = () => { let v = signed(); while (t[i] === '*' || t[i] === '/') v = t[i++] === '*' ? v * signed() : v / signed(); return v; };
  const signed = () => (t[i] === '-' ? (i++, -signed()) : power());
  const power = () => { const v = atom(); return t[i] === '^' ? (i++, v ** signed()) : v; };
  const atom = () => {
    if (t[i] === '(') { i++; const v = sum(); if (t[i++] !== ')') throw new Error('bracket'); return v; }
    if (!/^[\d.]/.test(t[i] || '')) throw new Error('number');
    return toNum(t[i++]);
  };
  const v = sum();
  if (i !== t.length) throw new Error('left over');
  return v;
}

function sum(text) {
  const asked = LEAD.test(text) || /=\s*\??$/.test(text);
  const verb = /^(?:please\s+)?(?:calculate|compute|work out|solve)\b/i.test(text) || /=\s*\??$/.test(text);
  let s = text.replace(LEAD, '').replace(/\bequals?\b\s*$/i, '').replace(/[\s?=.]+$/, '');
  const pct = s.match(new RegExp(`^(${NUM})\\s*(?:%|percent)\\s+of\\s+(${NUM})$`, 'i'));
  if (pct) return goodCommas(s) ? show((toNum(pct[1]) / 100) * toNum(pct[2])) : null;
  s = s.replace(/\bmultiplied by\b|\btimes\b|×|(?<=\d)\s*x\s*(?=\d)/gi, '*').replace(/\bdivided by\b|÷/gi, '/')
    .replace(/\bplus\b/gi, '+').replace(/\bminus\b|−/gi, '-').replace(/\bto the power of\b|\*\*/gi, '^').replace(/\bsquared\b|²/gi, '^2').replace(/\bcubed\b|³/gi, '^3');
  if (!asked || !/\d\s*\)?\s*[-+*/^]/.test(s) || !goodCommas(s)) return null;
  // 24/7, 9/11, 12-25 and 555-1234 are not sums unless the user says so.
  if (!verb && /^\d+([-/]\d+)+$/.test(s)) return null;
  try { return show(evaluate(s)); } catch (_) { return null; }
}

// ── Conversions (US cups, gallons and fluid ounces) ──────────────────────────

const UNITS = [
  ['length', 0.001, 'millimeters', 'mm|millimet(?:er|re)s?'], ['length', 0.01, 'centimeters', 'cm|centimet(?:er|re)s?'],
  ['length', 1, 'meters', 'm|met(?:er|re)s?'], ['length', 1000, 'kilometers', 'km|kms|kilomet(?:er|re)s?'],
  ['length', 0.0254, 'inches', 'inch|inches'], ['length', 0.3048, 'feet', 'ft|foot|feet'],
  ['length', 0.9144, 'yards', 'yd|yds|yards?'], ['length', 1609.344, 'miles', 'mi|miles?'],
  ['mass', 0.001, 'milligrams', 'mg|milligrams?'], ['mass', 1, 'grams', 'g|grams?'], ['mass', 1000, 'kilograms', 'kg|kgs|kilos?|kilograms?'],
  ['mass', 28.349523125, 'ounces', 'oz|ounces?'], ['mass', 453.59237, 'pounds', 'lb|lbs|pounds?'],
  ['volume', 1, 'milliliters', 'ml|millilit(?:er|re)s?'], ['volume', 1000, 'liters', 'l|lit(?:er|re)s?'],
  ['volume', 4.92892159375, 'teaspoons', 'tsp|teaspoons?'], ['volume', 14.78676478125, 'tablespoons', 'tbsp|tablespoons?'],
  ['volume', 29.5735295625, 'fluid ounces', 'fl\\.? ?oz|fluid ounces?'], ['volume', 236.5882365, 'cups', 'cups?'],
  ['volume', 473.176473, 'pints', 'pints?'], ['volume', 946.352946, 'quarts', 'quarts?'], ['volume', 3785.411784, 'gallons', 'gal|gallons?'],
  ['time', 1, 'seconds', 'secs?|seconds?'], ['time', 60, 'minutes', 'mins?|minutes?'], ['time', 3600, 'hours', 'hrs?|hours?'],
  ['time', 86400, 'days', 'days?'], ['time', 604800, 'weeks', 'weeks?'],
  ['speed', 1, 'km/h', 'km/h|kph|kmh|kilomet(?:er|re)s per hour'], ['speed', 1.609344, 'mph', 'mph|miles per hour'],
  ['temp', 0, '°C', '(?:°|degrees? )?(?:c|celsius|centigrade)'], ['temp', 1, '°F', '(?:°|degrees? )?(?:f|fahrenheit)'],
].map(([kind, size, name, re]) => ({ kind, size, name, re: new RegExp(`^(?:${re})$`, 'i') }));
const unit = (s) => UNITS.find((u) => u.re.test(s.trim()));

function convert(text) {
  const s = text.replace(/[\s?.]+$/, '').replace(/^please\s+/i, '');
  let n, from, to;
  let m = s.match(new RegExp(`^how many ([a-z .°/]+?) (?:are |is )?(?:there )?in (?:(${NUM})|an?|one) ?([a-z .°/]+)$`, 'i'));
  if (m) [, to, n, from] = m;
  else {
    m = s.match(new RegExp(`^(?:what['’]?s |what is |convert |how much is )?(${NUM}) ?([a-z .°/]+?) (?:in|to|into) ([a-z .°/]+)$`, 'i'));
    if (!m) return null;
    [, n, from, to] = m;
  }
  if (n && !goodCommas(n)) return null;
  let a = unit(from), b = unit(to);
  const v = n ? toNum(n) : 1;
  // "Ounces in a cup" means fluid ounces.
  if (a?.name === 'ounces' && b?.kind === 'volume') a = unit('fl oz');
  if (b?.name === 'ounces' && a?.kind === 'volume') b = unit('fl oz');
  if (!a || !b || a === b || a.kind !== b.kind || (v < 0 && a.kind !== 'temp')) return null;
  const r = show(a.kind !== 'temp' ? (v * a.size) / b.size : b.size ? v * 1.8 + 32 : (v - 32) / 1.8);
  return r && { ...r, text: r.text + (b.name[0] === '°' ? '' : ' ') + b.name };
}

/** The answer as text ("84", "about 3.1069 miles"), or '' when this is a job for the AI. */
function answer(original) {
  const text = String(original || '').trim().replace(/\s+/g, ' ');
  if (!/\d|\ban?\b|\bone\b/i.test(text) || text.length > 120) return '';
  const r = convert(text) || sum(text);
  return r ? (r.exact ? '' : 'about ') + r.text : '';
}

window.EcoLocalAnswer = { answer };
})();
