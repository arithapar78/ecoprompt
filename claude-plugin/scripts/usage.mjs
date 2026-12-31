// Reads token counts from Claude Code's own chat files on this computer.
// Privacy: only numbers, model names and times are kept. No text is stored, printed or sent.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import readline from 'node:readline';

// US dollars per million tokens: [new input, 5-minute cache write, 1-hour cache write, cache read, output].
// Source: platform.claude.com/docs/en/about-claude/pricing, checked 2026-12-31.
export const PRICES = {
  'claude-fable-5-2': [8, 10, 16, 0.2, 40],
  'claude-fable-5-1': [10, 12.5, 20, 0.25, 50],
  'claude-fable-5': [10, 12.5, 20, 1, 50],
  'claude-opus-5-6': [4, 5, 8, 0.2, 20],
  'claude-opus-5-5': [4, 5, 8, 0.2, 20],
  'claude-opus-5': [5, 6.25, 10, 0.5, 25],
  'claude-opus-4-8': [5, 6.25, 10, 0.5, 25],
  'claude-opus-4-7': [5, 6.25, 10, 0.5, 25],
  'claude-opus-4-6': [5, 6.25, 10, 0.5, 25],
  'claude-opus-4-5': [5, 6.25, 10, 0.5, 25],
  'claude-sonnet-5-6': [2, 2.5, 4, 0.1, 10],
  'claude-sonnet-5-5': [2, 2.5, 4, 0.1, 10],
  'claude-sonnet-5': [2, 2.5, 4, 0.2, 10],
  'claude-sonnet-4-6': [3, 3.75, 6, 0.3, 15],
  'claude-haiku-5-5': [0.1, 0.125, 0.2, 0.01, 0.5],
  'claude-haiku-4-5': [1, 1.25, 2, 0.1, 5],
};
const HAIKU_5_5_LONG = [0.5, 0.625, 1, 0.05, 2.5]; // prompts over 100,000 tokens

// Exact model, or the model plus a date or a [1m] tag. An unknown model gets no price, never a guess.
export function priceFor(model, contextTokens = 0) {
  const id = String(model || '').replace(/\[.*\]$/, '').replace(/-\d{8}$/, '');
  if (id === 'claude-haiku-5-5' && contextTokens > 100000) return HAIKU_5_5_LONG;
  return Object.hasOwn(PRICES, id) ? PRICES[id] : null;
}

export function stepFrom(line) {
  if (!line.includes('"usage"')) return null;
  let j;
  try { j = JSON.parse(line); } catch { return null; }
  const u = j?.type === 'assistant' && j.message?.usage;
  if (!u || j.message.model === '<synthetic>') return null;
  const n = v => (Number.isFinite(v) && v > 0 ? v : 0);
  const written = n(u.cache_creation_input_tokens);
  const hour = Math.min(written, n(u.cache_creation?.ephemeral_1h_input_tokens));
  const s = {
    id: j.message.id || j.uuid, model: j.message.model, time: Date.parse(j.timestamp) || 0,
    side: !!j.isSidechain, fast: u.speed === 'fast',
    input: n(u.input_tokens), write5m: written - hour, write1h: hour,
    read: n(u.cache_read_input_tokens), output: n(u.output_tokens),
  };
  s.context = s.input + written + s.read;
  return s;
}

// One answer is saved as several lines with the same id. Keep the last, which has the final counts.
export async function addFile(file, steps, since = 0) {
  const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
  for await (const line of rl) {
    const s = stepFrom(line);
    if (s && s.time >= since) steps.set(s.id, s);
  }
}

export function lastMainStep(file, bytes = 1 << 20) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, bytes);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    for (const line of buf.toString('utf8').split('\n').reverse()) {
      const s = stepFrom(line);
      if (s && !s.side) return s;
    }
    return null;
  } finally { fs.closeSync(fd); }
}

export function jsonlUnder(dir) {
  let out = [];
  let items;
  try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const d of items) {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) out = out.concat(jsonlUnder(p));
    else if (d.isFile() && d.name.endsWith('.jsonl')) out.push(p);
  }
  return out;
}

export const projectsDir = () =>
  path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');

export function total(steps) {
  const t = { steps: 0, reread: 0, fresh: 0, answers: 0, tokens: 0, unpriced: 0, fast: 0 };
  for (const s of steps) {
    t.steps++;
    t.tokens += s.context + s.output;
    const p = priceFor(s.model, s.context);
    if (!p) { t.unpriced++; continue; }
    if (s.fast) t.fast++;
    t.reread += s.read * p[3] / 1e6;
    t.fresh += (s.input * p[0] + s.write5m * p[1] + s.write1h * p[2]) / 1e6;
    t.answers += s.output * p[4] / 1e6;
  }
  t.cost = t.reread + t.fresh + t.answers;
  return t;
}

export const money = n => (n === 0 ? '$0.00' : n < 0.01 ? 'under $0.01' : '$' + n.toFixed(2));
export const count = n => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1000 ? Math.round(n / 1000) + 'k' : String(n));

export async function readStdin() {
  let s = '';
  for await (const c of process.stdin) s += c;
  return JSON.parse(s);
}
