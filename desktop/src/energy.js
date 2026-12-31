// Energy tab: renders snapshots and history pushed from the Rust monitor.
// The estimate math lives in Rust (energy_model.rs); this file only displays.

import { powerComparison } from './footprint.js';

const $ = (id) => document.getElementById(id);
const tauri = window.__TAURI__;
const BUCKET_MIN = 15;              // chart bar width
const DAY_MS = 24 * 3600 * 1000;

let history = [];
let chartTimer = null;
let lastApps = [];

const fmtW = (w) => (w < 10 ? w.toFixed(1) : Math.round(w).toString());
const fmtWh = (v) => (v < 10 ? v.toFixed(2) : v.toFixed(1));

function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

// Average watts per 15-minute bucket across the last 24 h.
function bucketize(entries, now = Date.now()) {
  const n = (24 * 60) / BUCKET_MIN;
  const start = now - DAY_MS;
  const sums = new Array(n).fill(0);
  const counts = new Array(n).fill(0);
  for (const e of entries) {
    if (e.ts < start || e.ts > now) continue;
    const i = Math.min(n - 1, Math.floor(((e.ts - start) / DAY_MS) * n));
    sums[i] += e.watts;
    counts[i]++;
  }
  return sums.map((s, i) => (counts[i] ? s / counts[i] : null));
}

let chartGeom = null;   // for the hover tooltip: { padL, bw, bars, max, plotH, padT, hover }

function roundBar(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h);
  ctx.beginPath();
  ctx.moveTo(x, y + h);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h);
  ctx.closePath();
}

function drawChart() {
  const canvas = $('e-chart');
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!w || !h) return;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, w, h);

  const bars = bucketize(history);
  const vals = bars.filter((v) => v !== null);
  const text = cssVar('--eco-text-3');
  ctx.font = '11px Recursive, -apple-system, "Segoe UI", sans-serif';
  ctx.fillStyle = text;
  chartGeom = null;

  if (!vals.length) {
    ctx.textAlign = 'center';
    ctx.fillText('History appears after the first 30-second sample.', w / 2, h / 2);
    return;
  }
  const padL = 34, padB = 22, padT = 26;
  const plotW = w - padL - 4, plotH = h - padB - padT;
  const max = Math.max(...vals) * 1.15 || 1;
  const bw = plotW / bars.length;
  const peak = vals.indexOf(Math.max(...vals));
  const peakIdx = bars.findIndex((v) => v === vals[peak]);

  // dashed grid + y labels
  ctx.strokeStyle = cssVar('--eco-grid');
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 5]);
  ctx.textAlign = 'right';
  for (const f of [0, 0.25, 0.5, 0.75, 1]) {
    const y = Math.round(padT + plotH * (1 - f)) + 0.5;
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - 4, y); ctx.stroke();
    ctx.fillStyle = text;
    ctx.fillText(String(Math.round(max * f)), padL - 6, y + 4);
  }
  ctx.setLineDash([]);

  const muted = cssVar('--eco-bar-muted');
  const accent = cssVar('--eco-accent');
  const accent2 = cssVar('--eco-accent-2');
  const gap = Math.min(2, bw * 0.25);
  bars.forEach((v, i) => {
    if (v === null) return;
    const bh = Math.max(2, (v / max) * plotH);
    const x = padL + i * bw + gap / 2;
    const y = padT + plotH - bh;
    const hot = i === peakIdx || i === hoverIdx;
    if (hot) {
      const g = ctx.createLinearGradient(0, y, 0, y + bh);
      g.addColorStop(0, accent); g.addColorStop(1, accent2);
      ctx.fillStyle = g;
    } else {
      ctx.fillStyle = muted;
    }
    roundBar(ctx, x, y, Math.max(2, bw - gap), bh, Math.min(6, bw / 2));
    ctx.fill();
  });

  // value bubble above the highlighted bar (hovered, else the peak)
  const bi = hoverIdx !== null && bars[hoverIdx] !== null ? hoverIdx : peakIdx;
  const bv = bars[bi];
  const bx = padL + bi * bw + bw / 2;
  const by = padT + plotH - Math.max(2, (bv / max) * plotH);
  const label = `${fmtW(bv)} W`;
  ctx.font = '600 11px Recursive, -apple-system, "Segoe UI", sans-serif';
  const tw = ctx.measureText(label).width + 14;
  const tx = Math.min(Math.max(bx - tw / 2, padL), w - tw - 4);
  const ty = Math.max(2, by - 24);
  ctx.fillStyle = cssVar('--eco-text-1');
  ctx.beginPath(); ctx.roundRect(tx, ty, tw, 20, 10); ctx.fill();
  ctx.fillStyle = cssVar('--eco-bg');
  ctx.textAlign = 'center';
  ctx.fillText(label, tx + tw / 2, ty + 14);

  // x labels
  ctx.font = '11px Recursive, -apple-system, "Segoe UI", sans-serif';
  ctx.fillStyle = text;
  ctx.textAlign = 'left';
  ctx.fillText('24 h ago', padL, h - 5);
  ctx.textAlign = 'center';
  ctx.fillText('12 h', padL + plotW / 2, h - 5);
  ctx.textAlign = 'right';
  ctx.fillText('now', w - 4, h - 5);
  chartGeom = { padL, bw, bars, count: bars.length };
}

let hoverIdx = null;
function onChartMove(e) {
  if (!chartGeom) return;
  const r = e.currentTarget.getBoundingClientRect();
  const i = Math.floor((e.clientX - r.left - chartGeom.padL) / chartGeom.bw);
  const next = i >= 0 && i < chartGeom.count && chartGeom.bars[i] !== null ? i : null;
  if (next !== hoverIdx) { hoverIdx = next; scheduleChart(); }
}
function onChartLeave() { if (hoverIdx !== null) { hoverIdx = null; scheduleChart(); } }

// Donut of estimated watts by app group, right now.
const DONUT_COLORS = ['--eco-accent', '--eco-warm', '--eco-hot', '--eco-slate', '--eco-text-3'];
function drawDonut(apps) {
  const canvas = $('e-donut');
  const dpr = window.devicePixelRatio || 1;
  const size = 160;
  canvas.width = size * dpr; canvas.height = size * dpr;
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, size, size);
  const total = apps.reduce((a, x) => a + x.watts, 0);
  const cx = size / 2, cy = size / 2, r = 60, lw = 16;
  ctx.lineWidth = lw;
  ctx.lineCap = 'round';
  if (!total) {
    ctx.strokeStyle = cssVar('--eco-border');
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.stroke();
    return;
  }
  const gap = apps.length > 1 ? 0.16 : 0;
  let a0 = -Math.PI / 2;
  apps.forEach((x, i) => {
    const sweep = (x.watts / total) * Math.PI * 2;
    const from = a0 + gap / 2, to = a0 + sweep - gap / 2;
    if (to > from) {
      ctx.strokeStyle = cssVar(DONUT_COLORS[i % DONUT_COLORS.length]);
      ctx.beginPath(); ctx.arc(cx, cy, r, from, to); ctx.stroke();
    }
    a0 += sweep;
  });
  ctx.fillStyle = cssVar('--eco-text-1');
  ctx.textAlign = 'center';
  ctx.font = '700 22px Recursive, -apple-system, "Segoe UI", sans-serif';
  ctx.fillText(total < 10 ? total.toFixed(1) : Math.round(total), cx, cy + 4);
  ctx.fillStyle = cssVar('--eco-text-3');
  ctx.font = '11px Recursive, -apple-system, "Segoe UI", sans-serif';
  ctx.fillText('W by apps', cx, cy + 22);
}

function renderLegend(apps) {
  const total = apps.reduce((a, x) => a + x.watts, 0);
  const ul = $('e-legend');
  if (!apps.length || !total) { ul.replaceChildren(Object.assign(document.createElement('li'), { className: 'muted', textContent: 'Waiting for the first sample…' })); return; }
  ul.replaceChildren(...apps.map((x, i) => {
    const li = document.createElement('li');
    const dot = document.createElement('i');
    dot.style.background = cssVar(DONUT_COLORS[i % DONUT_COLORS.length]);
    const name = document.createElement('span'); name.className = 'name'; name.textContent = x.group;
    const pct = document.createElement('span'); pct.className = 'pct'; pct.textContent = `${Math.round((x.watts / total) * 100)}%`;
    li.append(dot, name, pct);
    return li;
  }));
}

function renderSnapshot(s) {
  if (!s) return;
  $('e-watts').textContent = fmtW(s.system_watts);
  $('h-watts').textContent = fmtW(s.system_watts);
  $('h-chip').hidden = !!s.warmup;
  const like = powerComparison(s.system_watts);
  $('e-bulbs').textContent = like.bulbs;
  $('e-water').textContent = like.water;
  $('e-compare').hidden = !!s.warmup;
  $('e-sub').textContent =
    `${s.cpu_pct.toFixed(0)}% CPU · ${s.device_class} defaults ${s.params.idle}–${s.params.max} W · estimate`;
  const b = $('e-battery');
  if (s.battery_watts != null) {
    b.hidden = false;
    b.textContent = `Measured (battery): ${s.battery_watts.toFixed(1)} W`;
  } else {
    b.hidden = true;
  }
  $('e-today').textContent = fmtWh(s.today_wh);
  $('e-ai-today').textContent = fmtWh(s.ai_today_wh);
  $('e-br-today').textContent = fmtWh(s.browser_today_wh);

  const list = $('e-apps');
  const max = Math.max(...s.top_apps.map((a) => a.watts), 0.001);
  list.replaceChildren(...s.top_apps.map((a) => {
    const li = document.createElement('li');
    li.className = 'app';
    const row = document.createElement('div');
    row.className = 'row';
    const name = document.createElement('span');
    name.textContent = a.group;
    if (a.kind === 'ai') {
      const t = document.createElement('span');
      t.className = 'tag';
      t.textContent = 'AI';
      name.append(t);
    }
    const val = document.createElement('span');
    val.textContent = `${a.watts.toFixed(2)} W`;
    row.append(name, val);
    const track = document.createElement('span');
    track.className = 'track';
    const bar = document.createElement('span');
    bar.className = 'bar';
    bar.style.width = `${Math.max(2, (a.watts / max) * 100)}%`;
    track.append(bar);
    li.append(row, track);
    return li;
  }));
  lastApps = s.top_apps;
  drawDonut(lastApps);
  renderLegend(lastApps);
  if (!s.warmup) {
    history.push({ ts: s.ts, watts: s.system_watts });
    if (history.length > 2880) history.shift();
  }
  scheduleChart();
}

function scheduleChart() {
  if (chartTimer) return;
  chartTimer = requestAnimationFrame(() => { chartTimer = null; if (!$('view-energy').hidden) { drawChart(); drawDonut(lastApps); } });
}

async function refresh() {
  history = await tauri.core.invoke('get_history');
  renderSnapshot(await tauri.core.invoke('get_energy_snapshot'));
  scheduleChart();
}

export function initEnergy() {
  if (!tauri) return;
  const { invoke } = tauri.core;
  tauri.event.listen('energy-sample', (e) => renderSnapshot(e.payload));
  window.addEventListener('focus', refresh);
  window.addEventListener('resize', scheduleChart);
  document.fonts.ready.then(scheduleChart); // canvas text drawn before the font loads uses a fallback
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', scheduleChart);

  // Tabs: Optimizer, Energy, and Settings (gear, top right)
  const tabs = [['tab-optimizer', 'view-optimizer'], ['tab-energy', 'view-energy'], ['tab-about', 'view-about'], ['tab-settings', 'view-settings']];
  function select(id) {
    for (const [t, v] of tabs) {
      const on = t === id;
      $(t).setAttribute('aria-selected', String(on));
      $(t).tabIndex = on ? 0 : -1;
      $(v).hidden = !on;
    }
    document.querySelector('.content').scrollTop = 0;
    if (id === 'tab-energy') refresh();
    if (id === 'tab-settings') document.dispatchEvent(new CustomEvent('settings-shown'));
  }
  window.ecoSelectTab = select;
  for (const [t] of tabs) $(t).addEventListener('click', () => select(t));
  document.querySelector('.topbar').addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const ids = tabs.map(([t]) => t);
    const cur = ids.indexOf(document.activeElement.id);
    if (cur < 0) return;
    const next = ids[(cur + (e.key === 'ArrowRight' ? 1 : ids.length - 1)) % ids.length];
    select(next); $(next).focus();
  });
  $('e-chart').addEventListener('mousemove', onChartMove);
  $('e-chart').addEventListener('mouseleave', onChartLeave);

  // Export
  $('e-export').addEventListener('click', async () => {
    const msg = $('e-export-msg');
    try {
      const path = await invoke('export_history');
      msg.classList.remove('error');
      msg.textContent = path ? `Saved to ${path}` : '';
    } catch (err) {
      msg.classList.add('error');
      msg.textContent = String(err);
    }
  });

  // Energy model settings
  const idle = $('p-idle'), max = $('p-max'), pmsg = $('p-msg');
  const say = (t, err = false) => { pmsg.textContent = t; pmsg.classList.toggle('error', err); };
  const fill = (p) => { idle.value = p.idle; max.value = p.max; };
  invoke('get_energy_snapshot').then((s) => { if (s) fill(s.params); });
  const num = (el) => (el.value === '' ? null : Number(el.value));
  $('p-save').addEventListener('click', async () => {
    try { fill(await invoke('set_energy_params', { idle: num(idle), max: num(max) })); say('Saved. Applies from the next sample.'); }
    catch (err) { say(String(err), true); }
  });
  $('p-reset').addEventListener('click', async () => {
    try { fill(await invoke('set_energy_params', { idle: null, max: null })); say('Back to defaults.'); }
    catch (err) { say(String(err), true); }
  });
}
