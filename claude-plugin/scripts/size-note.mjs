// After an answer: one note each time the chat passes a size mark. Shown to the person only, so it uses no tokens.
import fs from 'node:fs';
import path from 'node:path';
import { count, lastMainStep, money, priceFor, readStdin } from './usage.mjs';

const MARKS = [100000, 200000, 400000, 700000];

try {
  const e = await readStdin();
  const dir = path.join(process.argv[2], 'sizes');
  const step = fs.existsSync(e.transcript_path) && lastMainStep(e.transcript_path);
  if (step && /^[\w-]+$/.test(e.session_id)) {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, e.session_id);
    const seen = fs.existsSync(file) ? Number(fs.readFileSync(file, 'utf8')) || 0 : 0;
    const mark = MARKS.filter(m => step.context >= m).pop() || 0;
    if (mark !== seen) fs.writeFileSync(file, String(mark)); // also goes back down after /compact
    if (mark > seen) {
      const p = priceFor(step.model, step.context);
      const each = p ? `, about ${money(step.context * p[3] / 1e6)} each time (estimate)` : '';
      console.log(JSON.stringify({ systemMessage:
        `EcoPrompt: this chat is now ${count(step.context)} tokens. Claude re-reads it at every step${each}. New topic? Run /clear first.` }));
      const old = Date.now() - 30 * 864e5;
      for (const f of fs.readdirSync(dir)) {
        const q = path.join(dir, f);
        if (fs.statSync(q).mtimeMs < old) fs.unlinkSync(q);
      }
    }
  }
} catch { /* never disturb the chat */ }
