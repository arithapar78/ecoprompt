// "Water saved": passes numbers to Rust, which keeps the totals on this computer
// (src-tauri/src/water.rs), and shows them. No prompt text: only Wh per kind and a hash.
import { digest } from './telemetry.js';

const invoke = (...a) => window.__TAURI__.core.invoke(...a);
const $ = (id) => document.getElementById(id);
const W = () => window.EcoWater;

/** savings: { kind: Wh }. The same prompt counts once per app run. Never throws. */
export async function saveWater(original, savings) {
  try {
    const real = Object.fromEntries(Object.entries(savings).filter(([, wh]) => wh > 0));
    if (Object.keys(real).length) await invoke('water_save', { savings: real, key: await digest(original) });
  } catch (_) { /* never in the way */ }
}

/** Show the one line of advice, and count what its button means. */
export function showAdvice(box, original) {
  window.EcoAdvice.show(box, window.EcoAdvice.advise(original), async (a) => {
    if (a.kind === 'local') { try { await navigator.clipboard.writeText(a.answer); } catch (_) { return false; } }
    await saveWater(original, { [a.kind]: W().WH[a.kind] });
  });
}

/** The "Water saved" card on the Energy tab, its setting, and the note after an AI session. */
export function initWater() {
  if (!window.__TAURI__) return;
  async function show() {
    let total;
    try { total = await invoke('water_total'); } catch (_) { return; }
    $('water-total').textContent = W().amount(W().ml(W().total(total)));
    $('water-lines').replaceChildren(...W().lines(total).map(([name, value]) => {
      const li = document.createElement('li');
      for (const t of [name, value]) li.appendChild(document.createElement('span')).textContent = t;
      return li;
    }));
  }
  $('tab-energy').addEventListener('click', show);
  window.addEventListener('focus', show);
  show();
  window.__TAURI__.event.listen('water-session-end', (e) => {
    const note = W().summary(e.payload);
    if (note) invoke('water_note', { message: `${note.headline}. ${note.detail}` });
  });
  const box = $('water-toggle');
  invoke('get_settings').then((s) => { box.checked = s.water_notes; });
  box.addEventListener('change', async () => {
    try { await invoke('set_water_notes', { enabled: box.checked }); } catch (_) { box.checked = !box.checked; }
  });
}
