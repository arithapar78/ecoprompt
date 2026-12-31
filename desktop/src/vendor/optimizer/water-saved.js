// lib/water-saved.js
// What each kind of saving is worth, and the sentence shown when an AI session ends.
// The desktop app vendors this file unchanged (npm run sync:optimizer).
//
// EVERYTHING HERE IS AN ESTIMATE. A saving is counted only when the user did something that
// avoids work for the AI: inserted a shorter prompt, asked for a short answer, turned thinking
// off, or used an answer worked out on this computer. Hints are never counted.
//
// Electricity: TokWatt (arXiv 2610.39846), typical values: 4.7 Wh for an answer with thinking,
// 0.34 Wh for a short chat answer. Short answers: 28% less energy on average in a study of 12
// open models (arXiv 2506.08686). Water: the optimizer's 1.8 liters per kWh, which is at the low
// end of what OpenAI published in December 2026 (1.7 to 2.8 for its middle request).
(function () {

const CHAT_WH = 0.34;
const WH = {
  thinking: 4.7 - CHAT_WH,
  local: CHAT_WH,
  short: 0.28 * CHAT_WH,
};
const ML_PER_WH = 1.8;
const MIN_ML = 1;                    // less than this is not worth interrupting anyone
const IDLE_MIN = 30;                 // a session also ends this long after its last saving
const KINDS = {
  thinking: 'turning thinking off',
  local: 'getting answers without AI',
  short: 'asking for short answers',
  trim: 'shorter prompts',
};

const ml = (wh) => wh * ML_PER_WH;
/** "8", "1.2", "0.06": two digits at most. */
const amount = (n) => (n >= 10 ? Math.round(n).toLocaleString('en-US') : String(Number(n.toPrecision(n >= 1 ? 2 : 1))));
const about = (wh) => `about ${amount(ml(wh))} mL`;

/** byKind: { thinking: Wh, ... }. Null while the total is too small to mention. */
function summary(byKind) {
  const kinds = Object.keys(KINDS).filter((k) => byKind?.[k] > 0).sort((a, b) => byKind[b] - byKind[a]);
  const wh = kinds.reduce((t, k) => t + byKind[k], 0);
  if (ml(wh) < MIN_ML) return null;
  return {
    headline: `You saved ${about(wh)} of water this session`,
    detail: `Estimate. Mostly from ${KINDS[kinds[0]]}.`,
    badge: ml(wh) < 100 ? `${Math.round(ml(wh))}mL` : '+',
  };
}

/** Lines for the "Water saved" card. */
function lines(byKind) {
  return Object.keys(KINDS).filter((k) => byKind?.[k] > 0)
    .map((k) => [KINDS[k][0].toUpperCase() + KINDS[k].slice(1), `${amount(ml(byKind[k]))} mL`]);
}
const total = (byKind) => Object.keys(KINDS).reduce((t, k) => t + (byKind?.[k] || 0), 0);

(typeof window === 'undefined' ? self : window).EcoWater = { WH, KINDS, ML_PER_WH, IDLE_MIN, about, amount, ml, summary, lines, total };
})();
