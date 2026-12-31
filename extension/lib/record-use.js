// lib/record-use.js
// Reports the NUMBERS of an Optimize or a widget Insert to the service worker, which keeps
// the running total and sends anonymous counts only if the user opted in
// (lib/analytics-tracker.js). No prompt text leaves this function: it passes counts, two
// short labels, and an opaque hash used to count the same prompt once.
// Same shape as desktop/src/telemetry.js.

async function ecoDigest(s) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(buf).slice(0, 12), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Something the user did that saves the AI work: { kind: Wh }. Numbers only. Never throws. */
async function ecoSaveWater(original, savings) {
  try {
    const items = Object.entries(savings).filter(([, wh]) => wh > 0).map(([kind, wh]) => ({ kind, wh }));
    if (items.length) await chrome.runtime.sendMessage({ type: 'SAVE_WATER', items, key: await ecoDigest(original) });
  } catch (_) { /* never in the way */ }
}

/** source: 'app' with outcome 'optimized', or 'widget' with 'inserted' | 'copied'. Never throws. */
async function ecoRecordUse({ original, optimized, source, outcome }) {
  try {
    const { original: originalTokens, optimized: optimizedTokens } = getTokenStats(original, optimized);
    await chrome.runtime.sendMessage({
      type: 'RECORD_USE',
      input: {
        originalTokens,
        optimizedTokens,
        originalChars: original.length,
        optimizedChars: optimized.length,
        source,
        outcome,
        dedupeKey: await ecoDigest(original + '\u0000' + optimized),
      },
    });
  } catch (_) { /* counting must never get in the way of the optimizer */ }
}
