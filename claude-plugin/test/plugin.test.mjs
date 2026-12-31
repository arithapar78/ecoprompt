// node --test claude-plugin/test/plugin.test.mjs   Made-up numbers only; no Claude account needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { addFile, priceFor, total } from '../scripts/usage.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'eco-'));
const SECRET = 'my secret prompt';
const step = (id, usage, extra = {}) => JSON.stringify({
  type: 'assistant', timestamp: new Date().toISOString(), ...extra,
  message: { id, model: extra.model || 'claude-opus-5-6', content: [{ type: 'text', text: SECRET }], usage },
});
const usage = (read, out = 0, write = 0, hour = 0) => ({
  input_tokens: 0, cache_read_input_tokens: read, output_tokens: out,
  cache_creation_input_tokens: write, cache_creation: { ephemeral_1h_input_tokens: hour },
});
const run = (script, input, args = [], env = {}) => {
  const r = spawnSync('node', [path.join(root, 'scripts', script), ...args],
    { input: JSON.stringify(input), encoding: 'utf8', env: { ...process.env, ...env } });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout ? JSON.parse(r.stdout) : null;
};

test('cost is right, and an answer saved as several lines counts once', async () => {
  const f = path.join(tmp(), 'a.jsonl');
  fs.writeFileSync(f, [step('m1', usage(1e6, 1)), step('m1', usage(1e6, 1e5, 2e5, 1e5)), '{broken "usage"'].join('\n'));
  const steps = new Map();
  await addFile(f, steps);
  const t = total(steps.values());
  assert.equal(t.steps, 1);
  assert.ok(Math.abs(t.reread - 0.2) < 1e-9);
  assert.ok(Math.abs(t.fresh - (0.5 + 0.8)) < 1e-9);
  assert.ok(Math.abs(t.answers - 2) < 1e-9);
});

test('prices: dates and [1m] match, unknown models are never guessed', () => {
  assert.deepEqual(priceFor('claude-haiku-4-5-20251001'), priceFor('claude-haiku-4-5'));
  assert.deepEqual(priceFor('claude-opus-5-6[1m]'), priceFor('claude-opus-5-6'));
  assert.equal(priceFor('claude-opus-9'), null);
  assert.notDeepEqual(priceFor('claude-haiku-5-5', 100001), priceFor('claude-haiku-5-5', 100000));
});

test('receipt blocks the command, includes helpers, and shows no chat text', () => {
  const d = tmp(), f = path.join(d, 's1.jsonl');
  fs.writeFileSync(f, step('m1', usage(1e6)));
  fs.mkdirSync(path.join(d, 's1/subagents'), { recursive: true });
  fs.writeFileSync(path.join(d, 's1/subagents/agent-1.jsonl'), step('m2', usage(1e6), { isSidechain: true }));
  const r = run('receipt.mjs', { command_name: 'ecoprompt:receipt', command_args: '', transcript_path: f });
  assert.equal(r.decision, 'block');
  assert.match(r.reason, /About \$0\.40/);
  assert.match(r.reason, /2 steps/);
  assert.ok(!JSON.stringify(r).includes(SECRET));
});

test('week adds up all chats and leaves out older steps', () => {
  const d = tmp(), p = path.join(d, 'projects/x');
  fs.mkdirSync(p, { recursive: true });
  fs.writeFileSync(path.join(p, 'a.jsonl'), step('m1', usage(1e6)));
  fs.writeFileSync(path.join(p, 'b.jsonl'), [step('m2', usage(1e6)),
    step('m3', usage(1e6), { timestamp: '2020-01-01T00:00:00Z' })].join('\n'));
  const r = run('receipt.mjs', { command_name: 'ecoprompt:receipt', command_args: 'week' }, [], { CLAUDE_CONFIG_DIR: d });
  assert.match(r.reason, /2 steps/);
});

test('size note: once per mark, again after the chat shrinks and regrows, silent when small or broken', () => {
  const d = tmp(), f = path.join(d, 't.jsonl');
  const at = n => { fs.writeFileSync(f, step('m' + n, usage(n))); return run('size-note.mjs', { session_id: 'abc-1', transcript_path: f }, [d]); };
  assert.equal(at(50000), null);
  assert.match(at(120000).systemMessage, /120k tokens.*\$0\.02/);
  assert.equal(at(150000), null);
  assert.ok(at(210000));
  assert.equal(at(30000), null);
  assert.ok(at(110000));
  assert.equal(run('size-note.mjs', { session_id: 'abc-1', transcript_path: '/nope' }, [d]), null);
});

test('no script can reach the internet, and the rules stay small', () => {
  for (const s of fs.readdirSync(path.join(root, 'scripts')))
    assert.doesNotMatch(fs.readFileSync(path.join(root, 'scripts', s), 'utf8'), /fetch\(|node:(http|https|net|dgram|child_process)/, s);
  assert.ok(Math.ceil(fs.readFileSync(path.join(root, 'hooks/rules.txt'), 'utf8').length / 4) <= 160);
});
