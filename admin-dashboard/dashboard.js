"use strict";

// Paste the deployed getAnalyticsStats URL here after firebase deploy
const STATS_ENDPOINT = "https://getanalyticsstats-5rbyyypj3a-ue.a.run.app/";

const STORAGE_KEY = "ecoprompt_admin_key";
const THEME_KEY = "ecoprompt_admin_theme";
const TOP_ROWS = 10;
const LED_BULB_W = 6;    // same bulb as the extension and desktop app
const ML_PER_CUP = 237;  // US cup

const $ = (id) => document.getElementById(id);
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

const adminKeyInput = $("adminKey");
const authStatus = $("authStatus");
const refreshBtn = $("refreshBtn");
const errorBanner = $("errorBanner");
const dateInput = $("dateInput");
const monthInput = $("monthInput");
const platformSelect = $("platformSelect");
const segBtns = document.querySelectorAll(".seg-btn");
const sortBtns = document.querySelectorAll("[data-sort]");

const PLATFORM_LABELS = Object.fromEntries([...platformSelect.options].map((o) => [o.value, o.text]));
const ACTION_LABELS = { optimize: "Optimize", insert: "Insert" };

let currentRange = "all";
let users = [];
let sortKey = "tokensSaved";
let showAll = false;
let requestId = 0;

// ── Small helpers ─────────────────────────────────────────────────────────────
const fmt = (n) => (n == null || n === "" ? "—" : Number(n).toLocaleString());
const compact = (n) => Number(n).toLocaleString(undefined, { notation: "compact", maximumFractionDigits: 1 });
const plural = (n, one) => `${fmt(n)} ${one}${n === 1 ? "" : "s"}`;
const setText = (id, text) => { $(id).textContent = text; };

/** Everything from the server goes in as text, never as HTML. */
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

// ── Theme ─────────────────────────────────────────────────────────────────────
function labelTheme() {
  setText("themeBtn", document.body.classList.contains("light") ? "Dark mode" : "Light mode");
}
$("themeBtn").addEventListener("click", () => {
  const light = document.body.classList.toggle("light");
  localStorage.setItem(THEME_KEY, light ? "light" : "dark");
  labelTheme();
});

// ── Admin key ─────────────────────────────────────────────────────────────────
function showKeyCard(show) {
  $("keyCard").classList.toggle("hidden", !show);
  $("keyBtn").setAttribute("aria-expanded", String(show));
}
$("keyBtn").addEventListener("click", () => showKeyCard($("keyCard").classList.contains("hidden")));

function saveKey() {
  const key = adminKeyInput.value.trim();
  if (!key) { authStatus.textContent = "Enter a key before saving."; return; }
  localStorage.setItem(STORAGE_KEY, key);
  authStatus.textContent = "Key saved in this browser.";
  fetchAndRender();
}
$("saveKeyBtn").addEventListener("click", saveKey);
adminKeyInput.addEventListener("keydown", (e) => { if (e.key === "Enter") saveKey(); });

$("clearKeyBtn").addEventListener("click", () => {
  localStorage.removeItem(STORAGE_KEY);
  adminKeyInput.value = "";
  authStatus.textContent = "Saved key cleared.";
});

// ── Filters: any change reloads, once there is a key ──────────────────────────
const reload = () => { if (adminKeyInput.value.trim()) fetchAndRender(); };

segBtns.forEach((btn) => btn.addEventListener("click", () => {
  currentRange = btn.dataset.range;
  segBtns.forEach((b) => {
    b.classList.toggle("active", b === btn);
    b.setAttribute("aria-pressed", String(b === btn));
  });
  dateInput.classList.toggle("hidden", currentRange !== "today");
  monthInput.classList.toggle("hidden", currentRange !== "month");
  reload();
}));
[dateInput, monthInput, platformSelect].forEach((input) => input.addEventListener("change", reload));
refreshBtn.addEventListener("click", fetchAndRender);

// ── Fetch ─────────────────────────────────────────────────────────────────────
function showError(msg) {
  errorBanner.textContent = msg;
  errorBanner.classList.toggle("hidden", !msg);
}

async function fetchAndRender() {
  showError("");
  const adminKey = adminKeyInput.value.trim();
  if (!adminKey) {
    showKeyCard(true);
    showError("Enter your admin key first.");
    return;
  }

  const params = new URLSearchParams({ range: currentRange });
  if (platformSelect.value !== "all") params.set("platform", platformSelect.value);
  if (currentRange === "today") params.set("date", dateInput.value);
  if (currentRange === "month") params.set("month", monthInput.value);

  const id = ++requestId; // a slow, older answer must not overwrite a newer one
  refreshBtn.textContent = "Loading…";
  refreshBtn.disabled = true;
  $("main").classList.add("loading");

  try {
    const res = await fetch(`${STATS_ENDPOINT}?${params}`, { headers: { "x-admin-key": adminKey } });
    const data = await res.json().catch(() => ({}));
    if (id !== requestId) return;
    if (res.status === 403) {
      showKeyCard(true);
      showError("Access denied (403). Check your admin key.");
    } else if (!res.ok) {
      showError(`Server error ${res.status}: ${data.error || "unknown"}`);
    } else {
      showKeyCard(false);
      render(data);
    }
  } catch (err) {
    if (id === requestId) showError(`Could not load the stats: ${err.message}`);
  } finally {
    if (id === requestId) {
      refreshBtn.textContent = "Refresh";
      refreshBtn.disabled = false;
      $("main").classList.remove("loading");
    }
  }
}

// ── Render ────────────────────────────────────────────────────────────────────
function render(data) {
  const s = data.summary || {};
  const saved = s.totalTokensSaved || 0;
  const prompts = s.totalPromptsOptimized || 0;
  const original = s.totalOriginalTokens || 0;
  const optimized = s.totalOptimizedTokens || 0;
  const filtered = data.platform && data.platform !== "all";
  users = data.users || [];

  countUp($("val-tokensSaved"), saved);
  const when = data.range === "today" ? dayName(data.date) : data.range === "month" ? monthName(data.month) : "All time";
  setText("sub-headline", `${when}, ${filtered ? PLATFORM_LABELS[data.platform] || data.platform : "all platforms"}`);
  $("heroDetail").classList.toggle("hidden", !original);
  $("heroTrim").style.setProperty("--kept", `${Math.min((optimized / (original || 1)) * 100, 100)}%`);
  setText("val-originalTokens", fmt(original));
  setText("val-optimizedTokens", fmt(optimized));
  setText("val-cutTokens", fmt(Math.max(original - optimized, 0)));
  renderPlant(saved);

  setText("lbl-events", filtered ? " (events)" : "");
  setText("val-prompts", fmt(prompts));
  setText("imp-avgPerPrompt", prompts ? `${plural(Math.round(saved / prompts), "token")} saved per prompt` : "");
  setText("val-activeUsers", fmt(s.activeUsers));
  setText("val-totalUsers", `of ${fmt(s.totalUsers)} total`);
  setText("val-reduction", `${s.averageReductionPercent ?? 0}%`);
  const best = topBy("reductionPercent");
  setText("imp-bestReduction", best ? `Best: ${best.label} at ${best.reductionPercent}%` : "");
  const wh = s.estimatedEnergyWhSaved || 0;
  const ml = s.estimatedWaterMlSaved || 0;
  setText("val-energy", wh > 0 ? `${short(wh)} Wh` : "0 Wh");
  setText("sub-energy", wh > 0 ? `${bulbTime(wh)} of LED light` : "");
  setText("val-water", ml >= 1000 ? `${short(ml / 1000)} L` : `${fmt(ml)} mL`);
  setText("sub-water", ml > 0 ? `About ${short(ml / ML_PER_CUP)} cups` : "");

  const days = fillDays(data.dailyTrend || []);
  setText("dailySub", days.length ? `Tokens saved, 31 days to ${dayName(days.at(-1).key)}` : "");
  renderColumns("chartDailyTrend", days, { name: dayName, axisName: dayName, every: 5, unit: "Day" });
  renderColumns("chartMonthlyTrend", fillMonths(data.monthlyTrend || []), { name: monthName, axisName: monthShort, every: 2, unit: "Month" });

  renderSplit("chartPlatform", data.byPlatform, PLATFORM_LABELS);
  renderSplit("chartAction", data.byAction, ACTION_LABELS);

  const active = topBy("promptsOptimized");
  setText("imp-mostActive", active ? `Most active: ${active.label} with ${plural(active.promptsOptimized, "prompt")}` : "");
  renderUsers();
}

const topBy = (key) => users.reduce((a, b) => (a && a[key] >= b[key] ? a : b), null);

function countUp(node, to) {
  const from = Number(node.dataset.value) || 0;
  node.dataset.value = to;
  if (reducedMotion.matches || document.hidden || from === to) { node.textContent = fmt(to); return; }
  const start = performance.now();
  (function step(now) {
    if (Number(node.dataset.value) !== to) return; // a newer value took over
    const t = Math.min(Math.max((now - start) / 800, 0), 1);
    node.textContent = fmt(Math.round(from + (to - from) * (1 - (1 - t) ** 3)));
    if (t < 1) requestAnimationFrame(step);
  })(start);
}

// Two significant digits, like the desktop app's comparisons.
const short = (n) => (n >= 10 ? fmt(Math.round(n)) : String(Number(n.toPrecision(2))));
function bulbTime(wh) {
  const minutes = (wh / LED_BULB_W) * 60;
  if (minutes < 1) return "Under a minute";
  return minutes < 90 ? `${short(minutes)} minutes` : `${short(minutes / 60)} hours`;
}

// ── The plant: 24 leaves, filled in by progress to the next milestone ─────────
const LEAF = "M0 0C-1-16 9-30 34-31C35-12 22 1 0 0Z";
const BRANCHES = [ // start, control, end; leaves sit along each curve
  { p: [[160, 284], [152, 170], [166, 52]], leaves: 10, from: 0.24 },
  { p: [[157, 214], [112, 200], [56, 132]], leaves: 7, from: 0.36 },
  { p: [[158, 178], [210, 170], [264, 104]], leaves: 7, from: 0.36 },
];
const LEAF_COUNT = BRANCHES.reduce((n, b) => n + b.leaves, 0);

function nextMilestone(n) {
  for (let base = 1000; ; base *= 10) {
    for (const m of [1, 2.5, 5]) if (base * m > n) return base * m;
  }
}

function renderPlant(saved) {
  const goal = nextMilestone(saved);
  const lit = Math.floor((saved / goal) * LEAF_COUNT);
  const leaves = [];
  const stems = BRANCHES.map(({ p: [a, c, b], leaves: n, from }) => {
    for (let k = 0; k < n; k++) {
      const t = from + ((1 - from) * k) / (n - 1);
      const at = (i) => (1 - t) ** 2 * a[i] + 2 * t * (1 - t) * c[i] + t * t * b[i];
      const slope = (i) => 2 * (1 - t) * (c[i] - a[i]) + 2 * t * (b[i] - c[i]);
      const heading = (Math.atan2(slope(1), slope(0)) * 180) / Math.PI + 90;
      const side = k === n - 1 ? 0 : k % 2 ? 1 : -1;
      // LEAF points up and right at about 42 degrees; mirror it for the left side.
      const turn = side === 0 ? heading - 42 : heading + side * 14;
      leaves.push({ y: at(1), tf: `translate(${at(0).toFixed(1)} ${at(1).toFixed(1)}) rotate(${turn.toFixed(1)}) scale(${side < 0 ? -1 : 1} 1)` });
    }
    return `<path class="stem" d="M${a}Q${c} ${b}"/>`;
  });
  leaves.sort((a, b) => b.y - a.y); // fills from the ground up
  // Only numbers and constants from this file go into this markup.
  $("plant").innerHTML =
    '<defs><linearGradient id="leafFill" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="var(--leaf-base)"/><stop offset="1" stop-color="var(--leaf-tip)"/></linearGradient></defs>' +
    `<path class="ground" d="M60 285H260"/>${stems.join("")}` +
    leaves.map((l, i) => `<g transform="${l.tf}"><path class="leaf${i < lit ? " lit" : ""}" style="--i:${i}" d="${LEAF}"/></g>`).join("");
  const caption = saved ? `${Math.floor((saved / goal) * 100)}% of the way to ${fmt(goal)} tokens` : "";
  setText("plantCaption", caption);
  $("plant").setAttribute("aria-label", caption || "Plant with no leaves filled in yet");
}

// ── Time series ───────────────────────────────────────────────────────────────
const utc = (iso, opts) => new Date(iso).toLocaleDateString(undefined, { timeZone: "UTC", ...opts });
const dayName = (d) => utc(`${d}T00:00:00Z`, { month: "short", day: "numeric" });
const monthName = (m) => utc(`${m}-01T00:00:00Z`, { month: "long", year: "numeric" });
const monthShort = (m) => utc(`${m}-01T00:00:00Z`, { month: "short" });

// The server leaves out days and months with no activity; put them back as zeros.
function fill(rows, field, count, stepBack) {
  if (!rows.length) return [];
  const byKey = new Map(rows.map((r) => [r[field], r]));
  const last = rows.at(-1)[field];
  return Array.from({ length: count }, (_, i) => {
    const key = stepBack(last, count - 1 - i);
    const r = byKey.get(key);
    return { key, tokens: r?.tokensSaved || 0, prompts: r?.promptsOptimized || 0 };
  });
}
const fillDays = (rows) => fill(rows, "date", 31, (last, n) =>
  new Date(Date.parse(`${last}T00:00:00Z`) - n * 864e5).toISOString().slice(0, 10));
const fillMonths = (rows) => fill(rows, "month", 12, (last, n) => {
  const [y, m] = last.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 - n, 1)).toISOString().slice(0, 7);
});

/** A clean tick step (1, 2 or 5 times a power of ten) giving at most 4 gridlines. */
function tickStep(max) {
  const raw = Math.max(max, 4) / 4;
  const pow = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 5, 10].find((m) => m * pow >= raw) * pow;
}

const tip = $("tip");
function showTip(row, name, rect) {
  tip.replaceChildren(el("b", "", plural(row.tokens, "token")), `${name(row.key)}, ${plural(row.prompts, "prompt")}`);
  tip.classList.remove("hidden");
  const half = tip.offsetWidth / 2 + 8;
  tip.style.left = `${Math.min(Math.max(rect.left + rect.width / 2, half), innerWidth - half)}px`;
  tip.style.top = `${rect.top}px`;
}

function renderColumns(id, rows, { name, axisName, every, unit }) {
  const box = $(id);
  box.replaceChildren();
  if (!rows.some((r) => r.tokens > 0)) { box.append(el("p", "empty", "Nothing saved here yet.")); return; }

  const max = Math.max(...rows.map((r) => r.tokens));
  const step = tickStep(max);
  const top = Math.ceil(max / step) * step;
  const bestIndex = rows.findIndex((r) => r.tokens === max);

  const plot = el("div", "plot");
  plot.tabIndex = 0;
  plot.setAttribute("role", "group");
  plot.setAttribute("aria-label", `Tokens saved by ${unit.toLowerCase()}. Use the left and right arrow keys, or open the table below.`);
  for (let v = step; v <= top; v += step) {
    const line = el("div", "grid-line");
    line.style.bottom = `${(v / top) * 100}%`;
    line.append(el("span", "", compact(v)));
    plot.append(line);
  }

  const cols = rows.map((row, i) => {
    const col = el("div", "col");
    const bar = el("div", `bar${i === bestIndex ? " best" : ""}`);
    bar.style.height = `${(row.tokens / top) * 100}%`;
    bar.style.setProperty("--i", i);
    col.append(bar);
    if (i === bestIndex) {
      const tag = el("span", "best-tag", `Best: ${fmt(max)}`);
      tag.style.bottom = `${(max / top) * 100}%`;
      col.append(tag);
    }
    if ((rows.length - 1 - i) % every === 0) col.append(el("span", "x-label", axisName(row.key)));
    col.addEventListener("pointerenter", () => select(i));
    plot.append(col);
    return col;
  });

  let on = -1;
  function select(i) {
    cols[on]?.classList.remove("on");
    on = i;
    if (i < 0) { tip.classList.add("hidden"); return; }
    cols[i].classList.add("on");
    const slot = cols[i].getBoundingClientRect();
    const height = (rows[i].tokens / top) * slot.height;
    showTip(rows[i], name, { left: slot.left, width: slot.width, top: slot.bottom - height });
  }
  plot.addEventListener("pointerleave", () => select(-1));
  plot.addEventListener("blur", () => select(-1));
  plot.addEventListener("keydown", (e) => {
    const move = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!move) return;
    e.preventDefault();
    select(on < 0 ? rows.length - 1 : Math.min(Math.max(on + move, 0), rows.length - 1));
  });

  const details = el("details", "as-table");
  const wrap = el("div");
  const table = el("table");
  table.append(tableRow("th", [unit, "Tokens saved", "Prompts"]),
    ...rows.map((r) => tableRow("td", [name(r.key), fmt(r.tokens), fmt(r.prompts)])).reverse());
  wrap.append(table);
  details.append(el("summary", "", "Show as table"), wrap);
  box.append(plot, details);
}

function tableRow(cell, values) {
  const tr = el("tr");
  tr.append(...values.map((v) => el(cell, "", v)));
  return tr;
}

// ── Platform and action splits ────────────────────────────────────────────────
function meterBar(value, max) {
  const bar = el("div", "split-fill");
  bar.style.width = `${(value / Math.max(max, 1)) * 100}%`;
  return bar;
}

function renderSplit(id, group, labels) {
  const box = $(id);
  const rows = Object.entries(group || {})
    .map(([k, v]) => ({ label: labels[k] || k, tokens: v.tokensSaved || 0, events: v.events || 0 }))
    .sort((a, b) => b.tokens - a.tokens);
  if (!rows.length) { box.replaceChildren(el("p", "empty", "No data for this range.")); return; }
  box.replaceChildren(...rows.map((r) => {
    const row = el("div", "split-row");
    row.append(el("span", "", r.label), meterBar(r.tokens, rows[0].tokens),
      el("span", "split-val", `${plural(r.tokens, "token")}, ${plural(r.events, "event")}`));
    return row;
  }));
}

// ── Leaderboard ───────────────────────────────────────────────────────────────
sortBtns.forEach((btn) => btn.addEventListener("click", () => {
  sortKey = btn.dataset.sort;
  sortBtns.forEach((b) => b.closest("th").removeAttribute("aria-sort"));
  btn.closest("th").setAttribute("aria-sort", "descending");
  renderUsers();
}));
$("showAllBtn").addEventListener("click", () => { showAll = !showAll; renderUsers(); });

function renderUsers() {
  const sorted = [...users].sort((a, b) => b[sortKey] - a[sortKey]);
  const maxSaved = Math.max(0, ...users.map((u) => u.tokensSaved));
  const body = $("usersBody");

  $("showAllBtn").classList.toggle("hidden", users.length <= TOP_ROWS);
  setText("showAllBtn", showAll ? `Show top ${TOP_ROWS}` : `Show all ${fmt(users.length)}`);

  if (!sorted.length) {
    const cell = el("td", "empty", "No users in this range.");
    cell.colSpan = 5;
    const tr = el("tr");
    tr.append(cell);
    body.replaceChildren(tr);
    return;
  }

  body.replaceChildren(...sorted.slice(0, showAll ? undefined : TOP_ROWS).map((u, i) => {
    const tr = tableRow("td", ["", "", "", fmt(u.promptsOptimized), ""]);
    const [rank, user, saved, , cut] = tr.children;
    rank.append(el("span", `rank${i < 3 ? " top" : ""}`, i + 1));
    user.append(el("b", "eco-mono", u.label));

    const savedMeter = el("div", "meter");
    savedMeter.append(el("span", "", fmt(u.tokensSaved)), meterBar(u.tokensSaved, maxSaved));
    saved.append(savedMeter);

    const cutMeter = el("div", "meter");
    const trim = el("div", "eco-trim");
    trim.style.setProperty("--kept", `${100 - Math.min(Math.max(u.reductionPercent, 0), 100)}%`);
    cutMeter.append(el("span", "", `${u.reductionPercent}%`), trim);
    cut.append(cutMeter);
    return tr;
  }));
}

// ── Start ─────────────────────────────────────────────────────────────────────
const now = new Date().toISOString(); // UTC, like the server
dateInput.value = now.slice(0, 10);
monthInput.value = now.slice(0, 7);
labelTheme();
renderPlant(0);
renderUsers();
["chartDailyTrend", "chartMonthlyTrend"].forEach((id) => $(id).append(el("p", "empty", "Load your stats to fill this in.")));

adminKeyInput.value = localStorage.getItem(STORAGE_KEY) || "";
if (adminKeyInput.value) fetchAndRender();
else showKeyCard(true);
