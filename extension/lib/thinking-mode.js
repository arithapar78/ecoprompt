// lib/thinking-mode.js
// Extension only. Is the AI's "thinking" mode on? Reads the labels of the buttons around the
// text box (content/widget.js collects them, after the user agreed) and nothing else on the page.
// Sites change their buttons often, so anything unclear is 'unknown', never a guess.
(function () {

const HOSTS = /(^|\.)(chatgpt\.com|chat\.openai\.com|claude\.ai|gemini\.google\.com|chat\.deepseek\.com|grok\.com|copilot\.microsoft\.com|perplexity\.ai)$/;
const ON = /\b(thinking|extended|deep ?think|reasoning|deep research)\b/i;
const OFF = /\b(instant|fast|flash|haiku)\b/i;
const TOGGLE = /^(think|deep ?think|reason|thinking|extended thinking|deep research)( mode)?$/i;
const LEVEL_ON = /^(medium|high|extra high|heavy|pro)$/i;     // steps of ChatGPT's thinking slider
const NOT_NOW = /\b(turn on|enable|try|add|start|switch to|choose|about)\b/i;

/** controls: [{ label, pressed }] with pressed true, false or null (the page does not say). */
function read(host, controls) {
  if (!HOSTS.test(host)) return 'unknown';
  const seen = new Set();
  for (const { label, pressed } of controls) {
    const text = label.replace(/\s+/g, ' ').trim();
    if (!text || text.length > 60 || NOT_NOW.test(text)) continue;
    if (TOGGLE.test(text) && pressed !== null) seen.add(pressed ? 'on' : 'off');
    else if (/^think$|^reason$|^deep ?think$|^deep research$/i.test(text)) continue; // a button, state unknown
    else if (ON.test(text)) seen.add(pressed === false ? 'off' : 'on');
    else if (OFF.test(text) && pressed !== false) seen.add('off');
    else if (LEVEL_ON.test(text) && host.endsWith('chatgpt.com')) seen.add('on');
  }
  return seen.has('on') ? 'on' : seen.has('off') ? 'off' : 'unknown';
}

window.EcoThinkingMode = { supports: (host) => HOSTS.test(host), read };
})();
