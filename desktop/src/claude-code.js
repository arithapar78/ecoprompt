// Energy tab: where the last 7 days of Claude Code tokens went. Rust reads the files and
// returns numbers only (src-tauri/src/claude_code.rs). Runs only when the button is clicked.
const $ = (id) => document.getElementById(id);

export const money = (n) => (n === 0 ? '$0.00' : n < 0.01 ? 'under $0.01' : `$${n.toFixed(2)}`);
export const tokens = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

/** What to show for the numbers from Rust. */
export function weekView(u) {
  const cost = u.reread + u.fresh + u.answers;
  const part = (n) => `${money(n)} (${cost ? Math.round((100 * n) / cost) : 0}%)`;
  const notes = [`${u.steps.toLocaleString('en-US')} ${u.steps === 1 ? 'step' : 'steps'}, ${tokens(u.tokens)} tokens.`];
  if (u.unpriced) notes.push(`${u.unpriced} used a model EcoPrompt has no price for, so they are not in the dollars.`);
  if (u.fast) notes.push(`${u.fast} used fast mode, which costs more than shown.`);
  if (cost) {
    const top = Math.max(u.reread, u.fresh, u.answers);
    notes.push(top === u.reread ? 'Biggest saving: start new topics with /clear, so old chat is not re-read.'
      : top === u.fresh ? 'Biggest saving: point Claude at exact files, and avoid long breaks mid-chat.'
        : 'Biggest saving: use a lower /effort or a smaller /model for easy jobs.');
  }
  notes.push('An estimate. On a monthly plan this is not your bill; it shows what uses up your limit.');
  return { cost: money(cost), reread: part(u.reread), fresh: part(u.fresh), answers: part(u.answers), note: notes.join(' ') };
}

export function initClaudeCode() {
  const btn = $('cc-show');
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    $('cc-msg').textContent = 'Adding it up…';
    try {
      const u = await window.__TAURI__.core.invoke('claude_code_week');
      $('cc-result').hidden = !u?.steps;
      if (!u) $('cc-msg').textContent = 'No Claude Code chats found on this computer.';
      else if (!u.steps) $('cc-msg').textContent = 'No Claude Code use in the last 7 days.';
      else {
        const v = weekView(u);
        for (const k of ['cost', 'reread', 'fresh', 'answers']) $(`cc-${k}`).textContent = v[k];
        $('cc-msg').textContent = v.note;
        btn.textContent = 'Refresh';
      }
    } catch (_) {
      $('cc-msg').textContent = 'Could not read the Claude Code files.';
    } finally { btn.disabled = false; }
  });
}
