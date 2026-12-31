// /ecoprompt:receipt. Blocks the command and prints the receipt instead, so no tokens are used.
import fs from 'node:fs';
import { addFile, count, jsonlUnder, money, projectsDir, readStdin, total } from './usage.mjs';

export function receipt(steps, title) {
  const list = [...steps.values()];
  if (!list.length) return `EcoPrompt receipt: ${title}\nNothing to show yet.`;
  const t = total(list);
  const pct = n => (t.cost ? Math.round(100 * n / t.cost) : 0) + '%';
  const row = (name, n) => `  ${name.padEnd(26)}${money(n).padStart(12)}${pct(n).padStart(6)}`;
  const out = [`EcoPrompt receipt: ${title}`];
  if (t.cost) {
    out.push(`About ${money(t.cost)} at API list prices (estimate)`, '',
      row('Re-reading the chat', t.reread),
      row('New text, files, results', t.fresh),
      row('Claude\'s answers', t.answers), '');
  }
  out.push(`${t.steps} ${t.steps === 1 ? 'step' : 'steps'}, ${count(t.tokens)} tokens in total.`);
  if (t.cost) {
    const top = Math.max(t.reread, t.fresh, t.answers);
    out.push(top === t.reread ? 'Biggest saving: start new topics with /clear, so old chat is not re-read.'
      : top === t.fresh ? 'Biggest saving: point Claude at exact files, and avoid long breaks mid-chat (after a break, the whole chat has to be loaded again).'
      : 'Biggest saving: use a lower /effort or a smaller /model for easy jobs. Thinking counts as answer.');
  }
  if (t.unpriced) out.push(`${t.unpriced} steps used a model EcoPrompt has no price for. They are not in the dollar figure.`);
  if (t.fast) out.push(`${t.fast} steps used fast mode, which costs more than shown.`);
  out.push('On a monthly plan this is not your bill. It shows what uses up your limit.');
  return out.join('\n');
}

async function main() {
  const e = await readStdin();
  if (e.command_name !== 'ecoprompt:receipt') return;
  const steps = new Map();
  let title = 'this chat';
  if (/\bweek\b/i.test(e.command_args || '')) {
    title = 'last 7 days on this computer';
    const since = Date.now() - 7 * 864e5;
    for (const f of jsonlUnder(projectsDir())) {
      try { if (fs.statSync(f).mtimeMs >= since) await addFile(f, steps, since); } catch { /* file went away */ }
    }
  } else {
    // Helpers (subagents) keep their own files in a folder named after the chat.
    const main = e.transcript_path;
    for (const f of [main, ...jsonlUnder(main.replace(/\.jsonl$/, ''))]) {
      if (fs.existsSync(f)) await addFile(f, steps);
    }
  }
  console.log(JSON.stringify({
    decision: 'block', reason: receipt(steps, title),
    hookSpecificOutput: { hookEventName: 'UserPromptExpansion', suppressOriginalPrompt: true },
  }));
}
if (process.argv[1]?.endsWith('receipt.mjs')) await main();
