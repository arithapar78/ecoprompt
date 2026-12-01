// Reports the NUMBERS of an Insert to Rust (which queues and sends them only if the user
// opted in). No prompt text leaves this function: it passes counts, two short labels and
// an opaque hash used to count the same optimized text once.
const invoke = (...a) => window.__TAURI__.core.invoke(...a);

async function digest(s) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(buf).slice(0, 12), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** source: 'widget' | 'menubar'; outcome: 'inserted' | 'copied'. Never throws. */
export async function recordInsert({ original, optimized, source, outcome }) {
  try {
    const s = window.EcoPromptOptimizer.calculateSavings(original, optimized);
    return await invoke('telemetry_record', {
      input: {
        originalTokens: s.originalTokens,
        optimizedTokens: s.optimizedTokens,
        originalChars: original.length,
        optimizedChars: optimized.length,
        source,
        outcome,
        dedupeKey: await digest(original + '\u0000' + optimized),
      },
    });
  } catch (_) {
    return null;
  }
}
