// app/energy.js
// The Energy tab: live readout, today's totals, history chart, share per site. Layout and
// words follow the desktop app (desktop/src/energy.js). Chart math and painting live in
// chart.js (global `EcoChart`); this file owns state, data, events and the HTML around it.
// The watts are the service worker's own numbers: never re-estimated here.

const C = window.EcoChart;

// ── View state ──────────────────────────────────────────────────────────────

let chartType = 'bar';    // 'bar' | 'line'
let chartRange = 'day';   // 'day' | 'week'

// Log scale: null means "decide automatically from the data"; true/false is a
// user override that sticks until the range or type changes.
let logScale = null;
let logUserSet = false;

// Dev-only sample data, see buildMock().
const MOCK = new URLSearchParams(location.search).get('mock');

// Series hidden via legend clicks, keyed by site key.
const hiddenSeries = new Set();

// Latest hit-test index from the last paint, for tooltip lookups.
let currentHits = [];

// Monotonic render token. Every async render captures the value at entry and
// bails if a newer render started meanwhile, so a slow Day fetch can never
// paint over a Week chart that was requested after it.
let renderToken = 0;

// ── Mock fixtures (dev only) ────────────────────────────────────────────────
// Enabled only by an explicit ?mock=<scenario> on the options page URL, so it
// can never affect a normal install.


function buildMock(name) {
  const now = Date.now();
  const H = (ts, watts, site) => ({ ts, watts, site });
  const hist = [];
  const daily = {};
  const dayKey = (ts) => {
    const d = new Date(ts);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const addDaily = (ts, site, wh) => {
    const k = dayKey(ts);
    daily[k] = daily[k] ?? { whTotal: 0, bySite: {} };
    daily[k].whTotal += wh;
    daily[k].bySite[site] = (daily[k].bySite[site] ?? 0) + wh;
  };

  switch (name) {
    case 'empty':
      break;

    case 'single':
      hist.push(H(now, 3.2, 'github.com'));
      addDaily(now, 'github.com', 0.009);
      break;

    case 'mixed': {
      // 2 h: one AI site at ~47 W plus two normal sites at 1–5 W.
      for (let i = 0; i < 720; i++) {
        const ts = now - (720 - i) * 10000;
        const pick = i % 3;
        if (pick === 0) hist.push(H(ts, 47 + Math.sin(i / 9) * 1.6, 'openai'));
        else if (pick === 1) hist.push(H(ts, 2.1 + Math.sin(i / 5) * 0.7, 'github.com'));
        else hist.push(H(ts, 4.4 + Math.cos(i / 7) * 0.9, 'news.ycombinator.com'));
      }
      for (let d = 4; d >= 0; d--) {
        const ts = now - d * 86400000;
        addDaily(ts, 'openai', 30 + d * 4);
        addDaily(ts, 'github.com', 1.6 + d * 0.2);
        addDaily(ts, 'news.ycombinator.com', 3.1);
      }
      break;
    }

    case 'outlier': {
      for (let i = 0; i < 200; i++) {
        const ts = now - (200 - i) * 10000;
        hist.push(H(ts, 2.4 + Math.sin(i / 6) * 0.5, 'github.com'));
      }
      hist.push(H(now - 900000, 476, 'deepseek'));
      for (let d = 3; d >= 0; d--) {
        addDaily(now - d * 86400000, 'github.com', 2.2);
      }
      addDaily(now, 'deepseek', 61);
      break;
    }

    case 'full': {
      const sites = ['openai', 'anthropic', 'github.com', 'news.ycombinator.com', 'youtube.com', null];
      for (let i = 0; i < 2880; i++) {
        const ts = now - (2880 - i) * 10000;
        const s = sites[i % sites.length];
        const base = s === 'openai' ? 47 : s === 'anthropic' ? 60 : s === 'youtube.com' ? 6 : 2.5;
        hist.push(H(ts, base + Math.sin(i / 11) * (base * 0.12), s));
      }
      for (let d = 9; d >= 0; d--) {
        const ts = now - d * 86400000;
        for (const s of sites) addDaily(ts, s ?? 'unknown', 4 + Math.abs(Math.sin(d + (s ? s.length : 1))) * 22);
      }
      break;
    }

    case 'gaps': {
      // 20 min of samples, a 40-min unfocused gap, then 20 min more.
      for (let i = 0; i < 120; i++) hist.push(H(now - 4800000 + i * 10000, 3.1, 'github.com'));
      for (let i = 0; i < 120; i++) hist.push(H(now - 1200000 + i * 10000, 4.4, 'github.com'));
      addDaily(now, 'github.com', 0.9);
      break;
    }

    case 'oneday': {
      for (let i = 0; i < 60; i++) hist.push(H(now - (60 - i) * 10000, 3.3, 'openai'));
      addDaily(now, 'openai', 18.5);
      addDaily(now, 'github.com', 2.4);
      break;
    }
  }
  return { history: hist, daily };
}

// ── Data access ─────────────────────────────────────────────────────────────

async function fetchHistory() {
  if (MOCK) return buildMock(MOCK).history;
  const res = await chrome.runtime.sendMessage({ type: 'GET_HISTORY' });
  return res?.history ?? [];
}

async function fetchDaily() {
  if (MOCK) return buildMock(MOCK).daily;
  const res = await chrome.runtime.sendMessage({ type: 'GET_DAILY' });
  return res?.daily ?? {};
}

// ── Stats ───────────────────────────────────────────────────────────────────

// Beyond this the newest sample no longer describes "now", so Current is shown
// as stale rather than as a confidently wrong number.
const STALE_AFTER_MS = 60000;

function setStatLabels(mode) {
  const week = mode === 'week';
  document.getElementById('stat-current-label').textContent = week ? 'Today' : 'Current';
  document.getElementById('stat-avg-label').textContent     = week ? 'Daily Avg' : 'Average';
  document.getElementById('stat-peak-label').textContent    = week ? 'Busiest Day' : 'Peak';
  const unit = week ? 'Wh' : 'W';
  document.getElementById('stat-current-unit').textContent = unit;
  document.getElementById('stat-avg-unit').textContent     = unit;
  document.getElementById('stat-peak-unit').textContent    = unit;
}

function setStats({ current, avg, peak, staleMs }) {
  const currentEl = document.getElementById('stat-current');
  const unitEl    = document.getElementById('stat-current-unit');

  if (current == null) {
    currentEl.textContent = '—';
    unitEl.textContent = staleMs != null ? 'stale' : unitEl.textContent;
  } else {
    currentEl.textContent = current;
  }

  document.getElementById('stat-avg').textContent  = avg  ?? '—';
  document.getElementById('stat-peak').textContent = peak ?? '—';
}

function dayStats(history) {
  if (history.length === 0) return { current: null, avg: null, peak: null };
  const sorted = [...history].sort((a, b) => a.ts - b.ts);
  const newest = sorted[sorted.length - 1];
  const age = Date.now() - newest.ts;
  const watts = sorted.map((e) => e.watts);
  return {
    // Stale readings are withheld: the newest sample belongs to whichever tab
    // last held focus, so after a minute it is not "current" in any useful sense.
    current: age > STALE_AFTER_MS ? null : newest.watts.toFixed(2),
    staleMs: age > STALE_AFTER_MS ? age : null,
    avg:  (watts.reduce((s, v) => s + v, 0) / watts.length).toFixed(2),
    peak: Math.max(...watts).toFixed(2),
  };
}

function weekStats(cols) {
  if (cols.length === 0) return { current: null, avg: null, peak: null };
  const totals = cols.map((c) => c.total);
  return {
    current: totals[totals.length - 1].toFixed(1),
    avg:  (totals.reduce((s, v) => s + v, 0) / totals.length).toFixed(1),
    peak: Math.max(...totals).toFixed(1),
  };
}

// ── Legend (HTML, below the canvas — never painted onto it) ─────────────────

function renderLegend(entries) {
  const el = document.getElementById('chart-legend');
  el.innerHTML = '';
  if (entries.length === 0) return;

  for (const e of entries) {
    const hidden = hiddenSeries.has(e.key);
    const item = document.createElement('button');
    item.type = 'button';
    item.classList.add('legend-item');
    if (hidden) item.classList.add('off');
    item.setAttribute('aria-pressed', String(!hidden));
    item.title = hidden ? `Show ${e.label}` : `Hide ${e.label}`;

    const dot = document.createElement('span');
    dot.className = 'legend-dot';
    dot.style.background = e.color;

    const text = document.createElement('span');
    text.textContent = e.label;

    item.append(dot, text);
    item.addEventListener('click', () => {
      if (hiddenSeries.has(e.key)) hiddenSeries.delete(e.key);
      else hiddenSeries.add(e.key);
      loadAndRender();
    });
    el.appendChild(item);
  }
}

// ── Tooltip ─────────────────────────────────────────────────────────────────

const canvasEl  = document.getElementById('chart');
const tooltipEl = document.getElementById('chart-tooltip');

function showTooltip(hit, mx, my) {
  const parts = [`<span class="tt-site"><span class="tt-dot" style="background:${hit.color}"></span>${escapeHtml(hit.label)}</span>`];

  parts.push(`<span class="tt-val">${formatTooltipValue(hit.value)} ${hit.unit}</span>`);
  if (hit.ts) parts.push(`<span class="tt-ts">${hit.tsFormat(hit.ts)}</span>`);

  tooltipEl.innerHTML = parts.join('');
  tooltipEl.hidden = false;

  // Keep the tooltip inside the wrapper.
  const wrap = document.getElementById('chart-wrap').getBoundingClientRect();
  const tw = tooltipEl.offsetWidth, th = tooltipEl.offsetHeight;
  let x = mx + 14, y = my - th - 10;
  if (x + tw > wrap.width) x = mx - tw - 14;
  if (y < 0) y = my + 16;
  tooltipEl.style.left = Math.max(0, x) + 'px';
  tooltipEl.style.top  = Math.max(0, y) + 'px';
}

function formatTooltipValue(v) {
  if (v >= 1000) return (v / 1000).toFixed(2) + 'k';
  if (v >= 100)  return v.toFixed(0);
  if (v >= 10)   return v.toFixed(1);
  return v.toFixed(2);
}

function hideTooltip() {
  tooltipEl.hidden = true;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

canvasEl.addEventListener('mousemove', (ev) => {
  // Mouse position in CSS pixels relative to the canvas box — the same space
  // the hit index was built in, so no canvas re-read is needed.
  const r = canvasEl.getBoundingClientRect();
  const mx = ev.clientX - r.left;
  const my = ev.clientY - r.top;
  const hit = C.hitTest(currentHits, mx, my);
  if (hit) showTooltip(hit, mx, my);
  else hideTooltip();
});

canvasEl.addEventListener('mouseleave', hideTooltip);

// ── Time formatting ─────────────────────────────────────────────────────────

const fmtClock = (ts) =>
  new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const fmtHour = (ts) =>
  new Date(ts).toLocaleTimeString([], { hour: 'numeric' });
const fmtDay = (ts) => {
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
};

// ── Scale helpers ───────────────────────────────────────────────────────────

function resolveLog(values) {
  if (logUserSet) return !!logScale;
  const auto = C.shouldAutoLog(values);
  logScale = auto;
  document.getElementById('log-toggle').checked = auto;
  return auto;
}

function setScaleBadge(active) {
  document.getElementById('scale-badge').hidden = !active;
}

// ── Render ──────────────────────────────────────────────────────────────────

function showEmpty(show) {
  document.getElementById('empty-msg').hidden = !show;
  document.getElementById('chart-wrap').hidden = show;
}

function setNote(text) {
  const el = document.getElementById('chart-note');
  el.textContent = text ?? '';
  el.hidden = !text;
}

async function loadAndRender() {
  const token = ++renderToken;

  setStatLabels(chartRange);

  const [history, daily] = await Promise.all([
    chartRange === 'day' ? fetchHistory() : Promise.resolve([]),
    fetchDaily(),
  ]);

  // A newer render started while we were awaiting — drop this one entirely
  // rather than painting stale data over it.
  if (token !== renderToken) return;

  hideTooltip();

  renderToday(daily);
  if (chartRange === 'day') renderDay(history);
  else renderWeek(daily);
  renderShares(chartRange === 'day' ? C.whBySiteFromHistory(history) : C.whBySiteFromDaily(daily));
}

function renderDay(history) {
  if (history.length === 0) {
    showEmpty(true);
    setStats({ current: null, avg: null, peak: null });
    renderLegend([]);
    setNote(null);
    setScaleBadge(false);
    currentHits = C.drawEmptyGrid(canvasEl, EcoTheme.isDark());
    return;
  }
  showEmpty(false);
  setStats(dayStats(history));

  const keys = [...new Set(history.map((e) => C.siteKey(e.site)))];
  const legend = keys.map((k) => ({ key: k, label: C.siteLabel(k), color: C.siteColor(k, EcoTheme.isDark()) }));

  // AI backend energy is a per-model constant upstream, not a measurement.
  // Say so rather than letting a flat line read as observed behaviour.
  const hasAI = keys.some((k) => k !== '__unknown__' && C.siteLabel(k) !== k);
  setNote(hasAI ? 'Backend AI energy is modeled per query, not measured.' : null);

  if (chartType === 'bar') {
    const hours = C.hourlyWh(history);
    const columns = hours.map((h) => {
      const segments = [];
      let acc = 0;
      for (const [key, wh] of h.bySite) {
        if (hiddenSeries.has(key)) continue;
        segments.push({ key, label: C.siteLabel(key), value: wh, stackBottom: acc, stackTop: acc + wh });
        acc += wh;
      }
      return { ts: h.ts, segments, total: acc };
    }).filter((c) => c.segments.length > 0);

    const max = columns.length ? Math.max(...columns.map((c) => c.total)) : 0;
    // Stacked bars are read column-to-column, so the totals are the comparison.
    const useLog = resolveLog(columns.map((c) => [c.total]));
    setScaleBadge(useLog);

    if (max <= 0) { currentHits = C.drawEmptyGrid(canvasEl, EcoTheme.isDark()); renderLegend(legend); return; }

    currentHits = C.drawBars(canvasEl, {
      columns, max, unit: 'Wh', tsFormat: fmtHour,
    }, { isDark: EcoTheme.isDark(), log: useLog });
    renderLegend(legend);
    document.getElementById('chart-range').textContent = 'Wh per hour (while browsing)';
    return;
  }

  // Line
  const { series, t0, t1, bucketMs } = C.bucketHistory(history);
  const visible = series.filter((s) => !hiddenSeries.has(s.key));
  const max = visible.length
    ? Math.max(...visible.flatMap((s) => s.buckets.map((b) => b.max)))
    : 0;
  // Grouped per site: a low-wattage site next to an AI site is what decides the
  // scale, not the spread within any one series.
  const useLog = resolveLog(visible.map((s) => s.buckets.map((b) => b.mean)));
  setScaleBadge(useLog);

  currentHits = C.drawLine(canvasEl, {
    series: visible.map((s) => ({
      key: s.key,
      label: C.siteLabel(s.key),
      visible: true,
      points: s.buckets.map((b) => ({ ts: b.ts, value: b.mean, min: b.min, max: b.max, n: b.n })),
    })),
    max, t0, t1,
    gapMs: Math.max(C.GAP_THRESHOLD_MS, bucketMs * 1.5),
    hasBand: true,
    unit: 'W',
    stamps: [t0, t1],
    tsFormat: fmtClock,
  }, { isDark: EcoTheme.isDark(), log: useLog });

  renderLegend(legend);
  document.getElementById('chart-range').textContent =
    `Watts · ${fmtClock(t0)}–${fmtClock(t1)}`;
}

function renderWeek(daily) {
  const cols = C.dailyColumns(daily);

  if (cols.length === 0) {
    showEmpty(true);
    setStats({ current: null, avg: null, peak: null });
    renderLegend([]);
    setNote(null);
    setScaleBadge(false);
    currentHits = C.drawEmptyGrid(canvasEl, EcoTheme.isDark());
    return;
  }
  showEmpty(false);
  setStats(weekStats(cols));

  const keys = [...new Set(cols.flatMap((c) => [...c.bySite.keys()]))];
  const legend = keys.map((k) => ({ key: k, label: C.siteLabel(k), color: C.siteColor(k, EcoTheme.isDark()) }));
  const hasAI = keys.some((k) => k !== '__unknown__' && C.siteLabel(k) !== k);
  setNote(hasAI ? 'Backend AI energy is modeled per query, not measured.' : null);

  if (chartType === 'bar') {
    const columns = cols.map((c) => {
      const segments = [];
      let acc = 0;
      for (const [key, wh] of c.bySite) {
        if (hiddenSeries.has(key) || wh <= 0) continue;
        segments.push({ key, label: C.siteLabel(key), value: wh, stackBottom: acc, stackTop: acc + wh });
        acc += wh;
      }
      return { ts: c.ts, segments, total: acc };
    });

    const max = Math.max(0, ...columns.map((c) => c.total));
    const useLog = resolveLog(columns.map((c) => [c.total]));
    setScaleBadge(useLog);

    if (max <= 0) { currentHits = C.drawEmptyGrid(canvasEl, EcoTheme.isDark()); renderLegend(legend); return; }

    currentHits = C.drawBars(canvasEl, {
      columns, max, unit: 'Wh', tsFormat: fmtDay,
    }, { isDark: EcoTheme.isDark(), log: useLog });
    renderLegend(legend);
    document.getElementById('chart-range').textContent = 'Wh (while browsing) · per day';
    return;
  }

  // Line: one series per site plus a bold total.
  const series = keys.filter((k) => !hiddenSeries.has(k)).map((k) => ({
    key: k,
    label: C.siteLabel(k),
    visible: true,
    points: cols.map((c) => ({ ts: c.ts, value: c.bySite.get(k) ?? 0, min: 0, max: 0, n: 1 })),
  }));
  if (series.length > 1) {
    series.push({
      key: '__total__',
      label: 'Total',
      visible: true,
      points: cols.map((c) => ({
        ts: c.ts,
        value: [...c.bySite.entries()].reduce((s, [k, v]) => s + (hiddenSeries.has(k) ? 0 : v), 0),
        min: 0, max: 0, n: 1,
      })),
    });
  }

  const max = Math.max(0, ...series.flatMap((s) => s.points.map((p) => p.value)));
  // The synthetic total line is excluded: it is by construction the largest
  // series and would bias the ratio toward log on every multi-site week.
  const useLog = resolveLog(
    series.filter((s) => s.key !== '__total__').map((s) => s.points.map((p) => p.value)),
  );
  setScaleBadge(useLog);

  currentHits = C.drawLine(canvasEl, {
    series, max,
    t0: cols[0].ts,
    t1: cols[cols.length - 1].ts,
    // One column per calendar day; nothing should ever break between them.
    gapMs: 86400000 * 1.5,
    hasBand: false,
    unit: 'Wh',
    stamps: cols.map((c) => c.ts),
    tsFormat: fmtDay,
  }, { isDark: EcoTheme.isDark(), log: useLog });

  renderLegend(legend);
  document.getElementById('chart-range').textContent = 'Wh (while browsing) · per day';
}

// ── Controls ────────────────────────────────────────────────────────────────

function persist() {
  chrome.storage.local.set({
    ecoPromptChartType:  chartType,
    ecoPromptChartRange: chartRange,
  });
}

function syncToggles() {
  document.querySelectorAll('[data-type]').forEach((b) => {
    const on = b.dataset.type === chartType;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
    b.tabIndex = on ? 0 : -1;
  });
  document.querySelectorAll('[data-range]').forEach((b) => {
    const on = b.dataset.range === chartRange;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
    b.tabIndex = on ? 0 : -1;
  });
}

function setType(next) {
  if (next === chartType) return;
  chartType = next;
  logUserSet = false;          // let the new view pick its own scale
  syncToggles();
  persist();
  loadAndRender();
}

function setRange(next) {
  if (next === chartRange) return;
  chartRange = next;
  logUserSet = false;
  syncToggles();
  persist();
  loadAndRender();
}

/** Arrow-key navigation within a role="tablist" group. */
function wireTablist(selector, apply) {
  const group = document.querySelectorAll(selector);
  group.forEach((btn) => {
    btn.addEventListener('click', () => apply(btn));
    btn.addEventListener('keydown', (ev) => {
      const items = [...group];
      const i = items.indexOf(btn);
      let next = null;
      if (ev.key === 'ArrowRight' || ev.key === 'ArrowDown') next = items[(i + 1) % items.length];
      else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowUp') next = items[(i - 1 + items.length) % items.length];
      else if (ev.key === 'Home') next = items[0];
      else if (ev.key === 'End') next = items[items.length - 1];
      if (next) {
        ev.preventDefault();
        next.focus();
        apply(next);
      }
    });
  });
}

wireTablist('[data-type]',  (b) => setType(b.dataset.type));
wireTablist('[data-range]', (b) => setRange(b.dataset.range));

document.getElementById('log-toggle').addEventListener('change', (ev) => {
  logScale = ev.target.checked;
  logUserSet = true;
  loadAndRender();
});

document.getElementById('clear-btn').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'CLEAR_HISTORY' });
  hiddenSeries.clear();
  await loadAndRender();
});

// ── Live readout ────────────────────────────────────────────────────────────
// In the popup: the page behind it. On the full page: the last page measured, because the
// page being looked at is this one.

const $e = (id) => document.getElementById(id);
const fmtW = (w) => (w < 10 ? w.toFixed(1) : Math.round(w).toString());
const fmtWh = (v) => (v < 10 ? v.toFixed(2) : v.toFixed(1));
const isAI = (key) => C.siteLabel(key) !== key && key !== '__unknown__';

async function readLive() {
  if (!EcoPopup) {
    const last = (await fetchHistory()).at(-1);
    return last && Date.now() - last.ts <= STALE_AFTER_MS
      ? { watts: last.watts, ai: null, where: C.siteLabel(C.siteKey(last.site)) } : null;
  }
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id == null) return null;
  const { totalWatts, ai } = await chrome.runtime.sendMessage({ type: 'GET_METRICS', tabId: tab.id });
  return totalWatts == null ? null : { watts: totalWatts, ai, where: 'this page' };
}

async function refreshLive() {
  const on = MOCK || (await ecoGetEnergyChoice()) === true;
  $e('energy-banner').hidden = on;
  const live = on ? await readLive() : null;

  $e('e-watts').textContent = live ? fmtW(live.watts) : '—';
  $e('h-watts').textContent = live ? fmtW(live.watts) : '—';
  $e('h-chip').hidden = !live || !EcoPopup;
  $e('e-compare').hidden = !live;
  $e('e-ai').hidden = !live?.ai?.modelName;
  $e('e-sub').textContent = !on ? 'Off'
    : live ? `Measured on ${live.where} · estimate`
      : EcoPopup ? 'Waiting for the first sample from this page…' : 'No page measured in the last minute.';
  if (!live) return;

  const ai = live.ai ?? {};
  const like = EcoFootprint.powerComparison(Math.max(0, live.watts - (ai.aiWatts ?? 0)), ai.aiWaterLPerHr ?? 0);
  $e('e-bulbs').textContent = EcoFootprint.powerComparison(live.watts).bulbs;
  $e('e-water').textContent = like.water;
  const co2 = (Math.max(0, live.watts - (ai.aiWatts ?? 0)) / 1000) * 386 + (ai.aiCo2GPerHr ?? 0);
  $e('e-co2').textContent = `About ${Number(co2.toPrecision(2))} g of CO₂ an hour`;
  if (ai.modelName) {
    const b = document.createElement('b');
    b.textContent = ai.modelName;
    $e('e-ai').replaceChildren(b, ` servers: ${fmtW(ai.aiWatts)} W of this`);
  }
}

// ── Today's totals and shares per site ──────────────────────────────────────

function renderToday(daily) {
  const d = new Date();
  const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const today = daily[key] ?? { whTotal: 0, bySite: {} };
  const ai = Object.entries(today.bySite).reduce((sum, [site, wh]) => sum + (isAI(site) ? wh : 0), 0);
  $e('e-today').textContent = fmtWh(today.whTotal);
  $e('e-ai-today').textContent = fmtWh(ai);
  $e('e-other-today').textContent = fmtWh(Math.max(0, today.whTotal - ai));
}

const cssVar = (name) => getComputedStyle(document.body).getPropertyValue(name).trim();
const sliceColor = (key) => (key === '__other__' ? cssVar('--eco-slate') : C.siteColor(key, EcoTheme.isDark()));

/** Donut, legend and top sites, for the range the chart shows. */
function renderShares(whMap) {
  const { slices, total } = C.pieSlices(whMap);
  drawDonut(slices, total);
  const waiting = () => {
    const li = document.createElement('li');
    li.className = 'muted';
    li.textContent = 'No data yet. Open some pages.';
    return li;
  };
  if (!total) {
    $e('e-legend').replaceChildren(waiting());
    $e('e-sites').replaceChildren(waiting());
    return;
  }
  $e('e-legend').replaceChildren(...slices.map((s) => {
    const li = document.createElement('li');
    const dot = document.createElement('i');
    dot.style.background = sliceColor(s.key);
    const name = Object.assign(document.createElement('span'), { className: 'name', textContent: s.label });
    const pct = Object.assign(document.createElement('span'), { className: 'pct', textContent: `${Math.round(s.share * 100)}%` });
    li.append(dot, name, pct);
    return li;
  }));

  const top = [...whMap].sort((a, b) => b[1] - a[1]).slice(0, 6);
  $e('e-sites').replaceChildren(...top.map(([key, wh]) => {
    const li = document.createElement('li');
    li.className = 'app';
    const row = Object.assign(document.createElement('div'), { className: 'row' });
    const name = Object.assign(document.createElement('span'), { textContent: C.siteLabel(key) });
    if (isAI(key)) name.append(Object.assign(document.createElement('span'), { className: 'tag', textContent: 'AI' }));
    row.append(name, Object.assign(document.createElement('span'), { textContent: `${fmtWh(wh)} Wh` }));
    const track = Object.assign(document.createElement('span'), { className: 'track' });
    const bar = Object.assign(document.createElement('span'), { className: 'bar' });
    bar.style.width = `${Math.max(2, (wh / top[0][1]) * 100)}%`;
    track.append(bar);
    li.append(row, track);
    return li;
  }));
}

function drawDonut(slices, total) {
  const canvas = $e('e-donut');
  const dpr = window.devicePixelRatio || 1;
  const size = 160, mid = size / 2, r = 60;
  canvas.width = size * dpr; canvas.height = size * dpr;
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  ctx.lineWidth = 16;
  ctx.lineCap = 'round';
  if (!total) {
    ctx.strokeStyle = cssVar('--eco-border');
    ctx.beginPath(); ctx.arc(mid, mid, r, 0, Math.PI * 2); ctx.stroke();
    return;
  }
  const gap = slices.length > 1 ? 0.3 : 0; // the round ends need the room
  let a0 = -Math.PI / 2;
  for (const s of slices) {
    const sweep = s.share * Math.PI * 2;
    const from = a0 + gap / 2, to = Math.max(from + 0.01, a0 + sweep - gap / 2);
    ctx.strokeStyle = sliceColor(s.key);
    ctx.beginPath(); ctx.arc(mid, mid, r, from, to); ctx.stroke();
    a0 += sweep;
  }
  ctx.fillStyle = cssVar('--eco-text-1');
  ctx.textAlign = 'center';
  ctx.font = '700 22px Recursive, -apple-system, "Segoe UI", sans-serif';
  ctx.fillText(fmtWh(total), mid, mid + 4);
  ctx.fillStyle = cssVar('--eco-text-3');
  ctx.font = '11px Recursive, -apple-system, "Segoe UI", sans-serif';
  ctx.fillText('Wh by site', mid, mid + 22);
}

// ── Wiring ──────────────────────────────────────────────────────────────────

const energyShown = () => !document.getElementById('view-energy').hidden;
const redraw = () => { if (energyShown()) loadAndRender(); };

let resizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(redraw, 150);
});
document.addEventListener('eco-theme', redraw);
document.fonts.ready.then(redraw); // canvas text drawn before the font loads uses a fallback

$e('energy-banner-on').addEventListener('click', () => ecoSetEnergyChoice(true));
chrome.storage.onChanged.addListener((changes) => { if (changes.ecoPromptEnergy) refreshLive(); });

(async () => {
  const s = await chrome.storage.local.get(['ecoPromptChartType', 'ecoPromptChartRange']);
  if (['bar', 'line'].includes(s.ecoPromptChartType)) chartType = s.ecoPromptChartType;
  if (['day', 'week'].includes(s.ecoPromptChartRange)) chartRange = s.ecoPromptChartRange;
  syncToggles();
  redraw();
  refreshLive();
  // Only while the page can be seen; samples arrive every 30 s, 5 s keeps the popup fresh.
  setInterval(() => { if (!document.hidden) refreshLive(); }, 5000);
})();
