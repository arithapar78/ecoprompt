// lib/prompt-optimizer.js
// EcoPrompt prompt optimizer — browser-safe, no external deps.
//
// One mode. Protected content (code, URLs, numbers, quotes) is never touched.
//
// Pipeline:
//   1. protect        — swap code/URLs/numbers/etc. to placeholders
//   2. fixTypos       — correct misspelled everyday words
//   3. wipePreamble   — erase the greeting and opener clause
//   4. numberSteps    — "first …, then …, finally …" becomes 1. 2. 3.
//   5. applySwaps     — phrase table: shorter wording, symbols, or nothing
//   6. compression    — structural patterns (from rules-db)
//   7. applyMath      — "at least 5" → ≥5, "5 or more" → 5+, "three" → 3
//   8. trimGrammar    — and → +, drop "for", and "that" where the sense survives
//   9. deleteFillers  — delete filler words, then is/are/am and "to"
//  10. cleanup, restore
//
// Loaded after: prompt-rules-db.js — the single source of truth for
//               REMOVAL_PHRASES, REMOVAL_WORDS, COMPRESSION_RULES, GENERATOR_GUIDANCE.
//               This file keeps NO word lists of its own.
// Exposes:      window.EcoPromptOptimizer

'use strict';

// ── Energy/water/CO2 constants ─────────────────────────────────────────────────
// Energy for the AI to READ one prompt token. EcoPrompt only cuts tokens the AI reads, never
// ones it writes, and a written token costs far more. A rough estimate, not a measurement:
//   2.33 Wh for a request with 1,000 tokens in and 1,000 out (GPT-5 in ai-energy-database.js,
//   arXiv 2505.09598), so about 0.0023 Wh per written token, divided by 150.
// 150 is the low end of the 150 to 850 times measured in arXiv 2610.19819. Other lab data
// (arXiv 2608.28044) suggests it can be near 30. All of it is from small models, so the true
// figure could be several times higher or lower.
// Was 0.001 until 2026-12-31, which is about right for a written token.
// functions/stats.js keeps the same number (tested).
const WH_PER_TOKEN         = 0.000015;
const LITERS_WATER_PER_KWH = 1.8;
const G_CO2_PER_KWH        = 386;
const KWH_PER_WH           = 0.001;

// ── Placeholder format ─────────────────────────────────────────────────────────
const PH_OPEN  = '§P';
const PH_CLOSE = '§';
const PH_RE    = /§P(\d+)§/g;

// ── Protection patterns ────────────────────────────────────────────────────────
// Each is a factory () => RegExp — fresh instance every call, no stale lastIndex.
const BRACKETS = () => /\{[^{}]*\}|\[[^\[\]]*\]/g;
const TABLES   = () => /(?:^\|.+\|[ \t]*$\n?)+/gm;
const PROTECTION_PATTERNS = [
  () => /```[\s\S]*?```|~~~[\s\S]*?~~~/g,                                          // fenced code
  () => /`[^`\n]+`/g,                                                               // inline code
  () => /https?:\/\/[^\s)>\]"',]+|ftp:\/\/[^\s)>\]"',]+/gi,                       // URLs
  () => /[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g,                     // email
  () => /\$\$[\s\S]+?\$\$|\$[^$\n]*[\\^_{}=<>+][^$\n]*\$|\$[a-zA-Z]\$|\\\(.+?\\\)|\\\[[\s\S]+?\\\]/g, // LaTeX
  () => /<\/?[A-Za-z][^<>\n]*>/g,                                                   // HTML tags
  () => /(^|\s)(?:[a-zA-Z]\)|\([a-z]\))(?=\s)/g,                                   // a) b) c)
  () => /(?<![\w§])[\w.]+(?:\([\w., ]*\))?(?: ?(?:\^|[*/=<>!+-]?=|[*/^]) ?[\w.(\\-][\w.)]*)+/g, // formulas, x = y, and/or
  () => /(?<!§)\b\w+(?:\.\w+)*\([^()\n]{0,60}\)/g,                                 // calls: foo.bar(x)
  () => /[@#$][A-Za-z_][\w-]*/g,                                                    // @names, #tags, $vars
  // camelCase, snake_case, file.ext, word2
  () => /(?<!§)\b(?:\w*[a-z0-9][A-Z]\w*|\w+_\w+|[a-z][\w-]*(?:\.[a-z][a-z0-9]*)+|[A-Za-z]+\d\w*)\b/g,
  () => /\b(?:GPT-?[0-9][\w.-]*|Claude[-\s]?[0-9][\w.-]*|Gemini[\w.-]*|Grok[\w.-]*|DeepSeek[\w.-]*|Llama[\w.-]*|Mistral[\w.-]*|PaLM[\w.-]*|Cohere[\w.-]*)\b/gi, // model names
  () => /\$\d(?:[\d,.]*\d)?/g,                                                        // dollar amounts
  () => /\b\d[\d,.]*\s*(?:x\s*\d[\d,.]*|DPI|dpi|px|em|rem|vh|vw|pt|cm|mm|in|ft|m|km|kg|g|lb|oz|ml|L|kWh|Wh|W|kW|MW|GW|ms|s|min|hr|hrs|MHz|GHz|TB|GB|MB|KB|°[CF]|%)\b/gi, // numbers+units
  () => /\b\d[\d,.]*\b/g,                                                           // bare numbers
  // Quoted strings: double quotes only. A single-quote pattern would treat the
  // apostrophes of two contractions ("doesn't … I'd") as an open/close pair and
  // freeze the whole span between them. Single-quoted spans are matched only
  // when both delimiters sit on non-letter boundaries.
  () => /"[^"\n]*"/g,                                                              // double-quoted strings
  () => /(^|[\s(])'[^'\n]*'(?=[\s).,!?;:]|$)/g,                                   // single-quoted strings
  BRACKETS,                                                                        // JSON
  () => /(?:^|\s)(\/[\w.\-]+(?:\/[\w.\-]+)+)/g,                                   // unix paths
  () => /[A-Za-z]:\\(?:[\w.\- ]+\\)*[\w.\- ]+/g,                                  // windows paths
  TABLES,                                                                          // markdown tables
  () => /\b\d{1,4}[\/\-]\d{1,2}[\/\-]\d{1,4}\b/g,                               // dates
];

// Brackets and tables keep their structure, but often hold plain sentences, and "the" is
// always removed. Code, URLs and quoted text inside them are already placeholders here, so
// only prose is touched. Needs a following word, so a cell holding just "the" is left alone.
const KEEPS_PROSE = new Set([BRACKETS, TABLES]);

function dropThe(segment) {
  return segment.replace(/(^|[\s|[{(])((?:the[ \t]+)+)(?=([\w§]))/gi, (m, lead, the, next) => {
    // "| The box" → "| Box": hand a leading capital on to the next word.
    return lead + (/^T/.test(the) && /[a-z]/.test(next) ? '\u0000' : '');
  }).replace(/\u0000([a-z])/g, (_, ch) => ch.toUpperCase());
}

// Code that nobody fenced. A line counts when its shape is code; an indented or closing
// line counts when it touches one.
const CODE_LINE = new RegExp('^\\s*(?:' + [
  '(?:async )?def \\w+\\(.*', 'class \\w+(?:\\(.*\\))?[:{].*', 'for \\w+(?:, ?\\w+)* in .+:', '(?:if|elif|while) .*[=<>()\\[\\].].*:',
  '(?:else|try|finally|except.*):', 'import [\\w.{*]+(?: as \\w+|,.*| from .*)?;?', 'from \\S+ import .*', '#\\s*(?:include|define|pragma)\\b.*',
  '(?:const|let|var|int|float|double|char|bool|string|void|auto|long) [\\w*]+ ?[=;(\\[].*', '(?:export |public |private |static |async )*function\\b ?\\w*.*',
  '(?:private|public|protected|final|static|using|package|namespace)\\b.*[;{]', '@\\w+(?:\\(.*\\))?', 'return\\b.*;', '(?:break|continue);', '.*[=(+-].*;', '.*(?:=>|[){;]) ?\\{', '\\{', '.*[\\w)] \\{', '[}\\])]+[;,)]*(?: else.*)?',
  '[\\w.$]+(?:\\[[^\\]]*\\])* ?[-+*/:]?= ?\\S.*', '[\\w.]+\\(.*\\)[;,]?', '//.*', '/\\*.*', '\\*/', '</?\\w[^\\n]*>', '>>> .*', '\\$ \\w.*',
  '(?:SELECT|INSERT INTO|UPDATE|DELETE FROM|CREATE TABLE|ALTER TABLE|FROM|(?:LEFT |INNER |RIGHT )?JOIN|WHERE|GROUP BY|ORDER BY)\\b.*',
].join('|') + ')\\s*$');

function protectCode(text, segs) {
  const lines = text.split('\n');
  const code = lines.map((l) => l.length < 2000 && CODE_LINE.test(l) && !/^\s*[-*•] /.test(l));
  if (!code.includes(true)) return text;
  const soft = (l) => /^(?:\s{2,}|\t)\S/.test(l) || /^\s*(?:#|--) ?\S/.test(l) || /[;,{}()[\]]\s*$/.test(l) && !/^\s*[A-Z][a-z]+ [a-z]+ /.test(l);
  for (let i = 1; i < lines.length; i++) if (!code[i] && code[i - 1] && soft(lines[i])) code[i] = true;
  for (let i = lines.length - 2; i >= 0; i--) if (!code[i] && code[i + 1] && soft(lines[i])) code[i] = true;
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (!code[i]) { out.push(lines[i]); continue; }
    let j = i;
    for (;;) {
      let k = j + 1;
      while (k < lines.length && !lines[k].trim()) k++;             // blank lines inside code
      if (k < lines.length && code[k]) j = k; else break;
    }
    segs.push(lines.slice(i, j + 1).join('\n'));
    out.push(PH_OPEN + (segs.length - 1) + PH_CLOSE);
    i = j;
  }
  return out.join('\n');
}

function protect(text) {
  const segs = [];
  text = protectCode(text, segs);
  for (const factory of PROTECTION_PATTERNS) {
    text = text.replace(factory(), (m, ...args) => {
      const hasGroup = args.length > 1 && typeof args[0] === 'string' && args[0].trim() === '';
      const lead  = hasGroup ? args[0] : '';
      const match = hasGroup ? m.slice(lead.length) : m;
      segs.push(KEEPS_PROSE.has(factory) ? dropThe(match) : match);
      return lead + PH_OPEN + (segs.length - 1) + PH_CLOSE;
    });
  }
  return { text, segs };
}

function restore(text, segs) {
  // A protected segment can hold earlier ones (a number inside a quote inside JSON), so
  // keep going until each is unwrapped. A segment only ever holds lower-numbered ones.
  const put = (t, below) => t.replace(PH_RE, (_, i) => (+i < below ? put(segs[+i], +i) : ''));
  return put(text, segs.length);
}

function protectSensitiveSegments(text) {
  const { text: p, segs } = protect(text);
  return { protected: p, segments: segs };
}
function restoreSensitiveSegments(text, segments) {
  return restore(text, segments);
}

// ── Removal lists ──────────────────────────────────────────────────────────────
// Single source of truth: prompt-rules-db.js. This file owns no word lists.

const PHRASES_TO_DELETE = REMOVAL_PHRASES;
const FILLERS           = [...REMOVAL_WORDS, ...MORE_REMOVAL_WORDS.trim().split(/\s+/)];


// ── Preamble wipe ──────────────────────────────────────────────────────────────
// Erases the full greeting sentence + opener clause in one shot, before any
// word-by-word passes, so no debris ("that you could,") is left behind.

const OPENER_WORDS = new Set((
  "a able also am an and any anyone appreciate as at basically be been bit bother but can chance could do "
  + "favor for from great has have help hey hi hello hope hoping i i'd i'm i’d i’m i've if in is it it'd it's just "
  + 'kindly know like little looking love maybe me might mind my need nice of ok okay on or perhaps please '
  + 'possible possibly question quick quickly really request so some someone something somebody sorry thank thanks '
  + 'that the there think this to today trying u us want wanted was we were will with wonder wondering would you your'
).split(' '));

function wipePreamble(text) {
  // 1. Strip a leading greeting clause ("Hello there! ", "Hi, …").
  //    Bounded to a few words on one line: an unbounded [\s\S]*? would run to
  //    the first '.'/'!' anywhere in the prompt and swallow the real request
  //    ("Hey, can you write a poem about the ocean? It doesn't need to…").
  text = text.replace(
    /^(?:hello|hi|hey|hiya|howdy|greetings|good (?:morning|afternoon|evening|day)|dear (?:assistant|ai|sir|madam))\b[^.!?\n]{0,20}[,.!]\s*/i,
    ''
  );

  // Not when the opener holds more than politeness: "Please do not write code" must keep
  // its "not", and "I am a nurse, please explain" its nurse.
  //
  // 2. If the text still starts with an opener trigger, find the first real
  //    action verb and erase everything before it.
  const triggers = [
    "i was", "i am", "i'm", "i'd", "i would", "i need", "i want",
    "could you", "can you", "would you", "please", "i hope", "i just",
    "i really", "so i", "basically", "i have a question", "my question is",
    "quick question", "i wanted", "i was wondering", "i was hoping",
  ];
  const lc = text.toLowerCase();
  if (triggers.some(t => lc.startsWith(t))) {
    const m = text.match(
      /\b(write|explain|create|list|generate|describe|summarize|translate|fix|debug|review|analyze|compare|find|show|give|provide|make|build|draft|outline|convert|check|edit|improve|rewrite|suggest|calculate|define|identify|tell|summarize)\b/i
    );
    // Never slice across a protected placeholder — the preamble wipe would
    // silently delete a URL / code block / number that protect() had set aside.
    if (m && m.index > 0) {
      const head = text.slice(0, m.index);
      if (/^[\w'’, ]*$/.test(head) && head.toLowerCase().match(/[\w'’]+/g).every((w) => OPENER_WORDS.has(w))) text = text.slice(m.index);
    }
  }

  return text;
}

// ── Debris cleanup ─────────────────────────────────────────────────────────────
// Removes grammatical leftovers after phrase deletion:
// "that you could,"  "you could,"  leading commas, "and", "but", etc.

function cleanDebris(text) {
  const patterns = [
    /^(that\s+(?:you|maybe|perhaps|possibly|it|we|they|he|she)\s+(?:could|would|might|can|should|will)[\s,]*)/i,
    /^(you\s+(?:could|would|might|can|should|will)[\s,]*)/i,
    /^((?:so\s+)?that[\s,]+)/i,
    /^(maybe[\s,]+)/i,
    /^(perhaps[\s,]+)/i,
    /^(if\s+(?:you|possible|it['']?s?\s+okay|that['']?s?\s+okay|you\s+don['']?t\s+mind)[\s,]*)/i,
    /^([,;]\s*)/,
    /^(and\s+)/i,
    /^(but\s+)/i,
    /^(or\s+)/i,
  ];
  let prev;
  do {
    prev = text;
    for (const re of patterns) text = text.replace(re, '');
    text = text.trim();
  } while (text !== prev);
  return text;
}

// ── Shared word helpers ────────────────────────────────────────────────────────

const words = (s) => new Set(s.trim().split(/\s+/));
const ACTIONS = words(ACTION_VERBS);
const HEADS   = words(OF_HEADS);
const NOUNS   = words(NOUN_TOO);
const PLUS    = '\u0002'; // our own "+", so one the user typed is never touched; cleanupText makes it "+"
const isCaps  = (s) => /[A-Z]{2}/.test(s) && !/[a-z]/.test(s.replace(PH_RE, ''));

// True when position i is where a sentence, line or bullet starts, so a capital there says
// nothing. A capital anywhere else marks a name, and names are left alone.
const startsSentence = (text, i) => /(?:^|[.!?:"(\n]|(?:^|\n)[ \t]*(?:[-*+•>#]+|\d+[.)]))[ \t]*$/.test(text.slice(Math.max(0, i - 12), i));

function matchCase(from, to, caps) {
  if (caps) return to.toUpperCase();
  return /^[A-Z]/.test(from) && /^[a-z]/.test(to) ? to[0].toUpperCase() + to.slice(1) : to;
}

// ── Spelling ───────────────────────────────────────────────────────────────────

// The usual slips for one word. The first letter is almost never the wrong one.
function typoSlips(word) {
  const out = new Set();
  for (let i = 1; i < word.length; i++) {
    const a = word.slice(0, i), c = word[i], b = word.slice(i + 1);
    if (b) out.add(a + b[0] + c + b.slice(1));                     // swapped: explian
    out.add(a + b);                                                // missing: explin
    out.add(a + c + c + b);                                        // doubled: expllain
    if (word.length > 6 && 'aeiou'.includes(c)) {
      for (const v of 'aeiou') out.add(a + v + b);                 // wrong vowel: seperate
    }
  }
  out.delete(word);
  return out;
}

let typoMap = null;
function getTypoMap() {
  if (typoMap) return typoMap;
  typoMap = new Map();
  const right = words(TYPO_WORDS), skip = words(TYPO_SKIP), twice = new Set();
  for (const w of right) {
    for (const slip of typoSlips(w)) {
      if (slip.length < 4 || right.has(slip) || skip.has(slip)) continue;
      if (typoMap.has(slip)) twice.add(slip);                      // could be two words: leave it
      typoMap.set(slip, w);
    }
  }
  for (const slip of twice) typoMap.delete(slip);
  for (const pair of words(TYPO_PAIRS)) {
    const [bad, good] = pair.split(':');
    typoMap.set(bad, good.replace(/_/g, ' '));
  }
  return typoMap;
}

const TYPO_TOKEN = /(^|[^\w§/\\@#.'’-])([A-Za-z]{3,})(?![\w§/\\@'’-]|\.\w)/g;

function fixTypos(text, found) {
  if (/\b(?:mis)?spel(?:l|led|ling|t)\b|\btypos?\b/i.test(text)) return text; // a prompt about spelling
  const map = getTypoMap(), caps = isCaps(text);
  return text.replace(TYPO_TOKEN, (m, lead, w, at) => {
    const to = map.get(w.toLowerCase());
    if (!to) return m;
    if (!caps && w !== w.toLowerCase() && !(startsSentence(text, at + lead.length) && /^[A-Z][a-z]+$/.test(w))) return m;
    if (found) found.push([w, to]);
    return lead + matchCase(w, to, caps);
  });
}

// [["recieve", "receive"], …] for the UI. Looks only outside protected content.
function findTypos(text) {
  const found = [], seen = new Set();
  if (text) fixTypos(protect(text).text, found);
  return found.filter(([w]) => !seen.has(w.toLowerCase()) && seen.add(w.toLowerCase()));
}

// ── Steps ──────────────────────────────────────────────────────────────────────
// "First read it, then list the risks. Finally, suggest a fix." → three numbered lines.
// Only when the pieces are orders; "if it fails, then retry" is not a list of steps.

const POLITE = "(?:please |also |kindly |just |you should |you must |you need to |you |can you |could you |i want you to |i need you to |i would like you to |i'd like you to )*";
const STEP_FIRST = /^(?:first(?:ly| of all| off)?|to start(?: with)?|to begin(?: with)?|start by|begin by)$/i;
const STEP_RE = new RegExp(
  '(^|[.!?;:]\\s+|,\\s*(?:and\\s+|but\\s+)?|\\s+and\\s+|\\byou to\\s+)'
  + '(first(?:ly| of all| off)?|to start(?: with)?|to begin(?: with)?|second(?:ly)?|third(?:ly)?|fourth(?:ly)?|fifth(?:ly)?'
  + '|(?:and )?then|next|after that|after this|afterwards?|following that|once (?:that is|that\'s|that’s|you are|you\'re|you’re) done(?: with that)?|finally|lastly|last(?: of all| but not least)?)'
  + '(,\\s*|\\s+)(?=' + POLITE + "([a-z§']+))", 'gi');

const firstWord = (s) => {
  const m = s.trim().match(new RegExp('^' + POLITE + "([a-z']+)", 'i'));
  return m ? m[1].toLowerCase() : '';
};

function numberSteps(text) {
  if (/^\s*(?:§P\d+§|\d+)[.)]\s/m.test(text)) return text; // already has a numbered list
  return text.split('\n').map((line) => {
    if (/^\s*(?:[-*+•#>|]|§P\d+§\s*$)/.test(line)) return line;
    const marks = [];
    for (const m of line.matchAll(STEP_RE)) {
      const start = m.index + m[1].length, word = m[2].toLowerCase(), next = (m[4] || '').toLowerCase();
      const from = marks.length ? marks[marks.length - 1].body : 0;
      const said = line.slice(from, m.index);
      const clause = said.slice(Math.max(said.lastIndexOf('. '), said.lastIndexOf('? '), said.lastIndexOf('! ')) + 1);
      if (!ACTIONS.has(next)) continue;
      const bare = !/,/.test(m[3]);
      if (bare && /^(?:second|third|fourth|fifth|last)$/.test(word)) continue;           // "last name"
      if (bare && /^(?:first|next)$/.test(word) && NOUNS.has(next) && !/^[.!?]|^$/.test(m[1])) continue;
      if (/then$/.test(word) && /\b(?:if|when|whenever|once|unless|since|until|while|by|even)\b/i.test(clause)) continue;
      marks.push({ at: m.index + (/^[.!?;:]/.test(m[1]) ? 1 : 0), body: start + m[2].length + m[3].length, first: STEP_FIRST.test(word) });
    }
    if (!marks.length) return line;

    let intro = '', steps = [];
    if (marks[0].first) {
      intro = line.slice(0, marks[0].at).replace(/\byou to\s*$/i, '');
      if (/\byou to\s*$/i.test(line.slice(0, marks[0].body - 1).replace(/\S+\s*$/, ''))) intro = intro.replace(/[^.!?]*$/, '');
    } else {
      // No "first": the sentence before the first marker is step 1, if it is an order too.
      const before = line.slice(0, marks[0].at).replace(/[.;,\s]+$/, '');
      const cut = Math.max(before.lastIndexOf('. '), before.lastIndexOf('? '), before.lastIndexOf('! '), before.lastIndexOf(': ')) + 1;
      if (!ACTIONS.has(firstWord(before.slice(cut)))) return line;
      intro = before.slice(0, cut);
      steps.push(before.slice(cut));
    }
    marks.forEach((k, i) => steps.push(line.slice(k.body, i + 1 < marks.length ? marks[i + 1].at : undefined)));
    if (steps.length < 2) return line;

    // What follows the last step's sentence is not part of the step.
    const last = steps[steps.length - 1], end = last.search(/[.!?](?=\s|$)/);
    const rest = end >= 0 ? last.slice(end + 1).trim() : '';
    if (end >= 0) steps[steps.length - 1] = last.slice(0, end);
    const strip = new RegExp('^' + POLITE, 'i');
    const list = steps.map((s, i) => `${i + 1}. ${s.trim().replace(strip, '').replace(/(?:[.,;]|,?\s+and)+$/i, '')}`);
    return [intro.trim(), ...list, rest].filter(Boolean).join('\n');
  }).join('\n');
}

// ── Phrase table ───────────────────────────────────────────────────────────────
// Every phrase in one Map, looked up longest-first at each word. A lookup costs the same
// with 500 entries or 50,000.

const forms = {
  s:   (w) => (/(?:s|x|z|ch|sh)$/.test(w) ? w + 'es' : /[^aeiou]y$/.test(w) ? w.slice(0, -1) + 'ies' : w + 's'),
  ed:  (w) => (/e$/.test(w) ? w + 'd' : /[^aeiou]y$/.test(w) ? w.slice(0, -1) + 'ied' : w + 'ed'),
  ing: (w) => (/[^e]e$/.test(w) ? w.slice(0, -1) + 'ing' : w + 'ing'),
};

let swapTable = null;
function getSwapTable() {
  if (swapTable) return swapTable;
  const map = new Map();
  for (const p of PHRASES_TO_DELETE) map.set(p.toLowerCase(), '');
  for (const [openers, middles] of WRAPPERS) {
    for (const o of openers.split('|')) for (const m of middles.split('|')) map.set(m ? `${o} ${m}` : o, '');
  }
  const put = (from, to) => { if (from !== to) map.set(from, to); };
  for (const v of words(SWAP_VERBS)) {
    const [a, b, past, ing] = v.split(':');
    put(a, b); put(forms.s(a), b === 'have' ? 'has' : forms.s(b));
    put(forms.ed(a), past || forms.ed(b)); put(forms.ing(a), ing || forms.ing(b));
  }
  for (const n of words(SWAP_NOUNS)) {
    const [a, b] = n.split(':');
    put(a, b); put(forms.s(a), forms.s(b));
  }
  for (const w of words(SWAP_WORDS)) { const [a, b] = w.split(':'); put(a, b); }
  for (const line of SWAP_PHRASES.split('\n')) {
    const cut = line.lastIndexOf(' >');
    if (cut < 0 || /^\s*\/\//.test(line)) continue;
    // "a | b > =≥": the last " >" may itself be the symbol, as in "> =>"
    const at = line.indexOf(' > ') >= 0 ? line.indexOf(' > ') : cut;
    const to = line.slice(at + 2).trim();
    for (const from of line.slice(0, at).split('|')) map.set(from.trim(), to);
  }
  let longest = 1;
  for (const k of map.keys()) longest = Math.max(longest, k.split(' ').length);
  swapTable = { map, longest };
  return swapTable;
}

function applySwaps(text, segs) {
  // A thank-you that is its own sentence goes as a whole. "a thank you note" stays.
  text = text.replace(/(^|[.!?,;]\s+|\n\s*)(?:many )?(?:thanks|thank you)(?: (?:so|very) much| a (?:lot|bunch|million)| again| in advance| for (?:your|the) (?:help|time|assistance))*\s*(?=[.!?,;\n]|$)/gi, '$1');
  text = text.replace(/(^|[.!?,;]\s+|\n\s*)(?:there is |there's )?no (?:rush|hurry|pressure|worries)(?: at all| though| or anything)?\s*(?=[.!?;\n]|$)/gi, '$1');
  const { map, longest } = getSwapTable(), caps = isCaps(text);
  for (let pass = 0; pass < 3; pass++) {
    const toks = [...text.matchAll(/[A-Za-z][A-Za-z'’]*(?:-[A-Za-z'’]+)*/g)];
    let out = '', pos = 0, changed = false;
    for (let i = 0; i < toks.length; i++) {
      const start = toks[i].index;
      if (/[\w§/\\@#$'’-]/.test(text[start - 1] || ' ')) continue;
      let key = '', hit = null;
      for (let n = 0; n < longest && i + n < toks.length; n++) {
        const t = toks[i + n];
        if (n) {
          const gap = text.slice(toks[i + n - 1].index + toks[i + n - 1][0].length, t.index);
          if (!/^[ \t]+$/.test(gap)) break;
          key += ' ';
        }
        key += t[0].toLowerCase().replace(/’/g, "'");
        const end = t.index + t[0].length;
        if (map.has(key) && !/^(?:[\w§/\\@'’-]|\.\w)/.test(text.slice(end, end + 2))) hit = { n, end, to: map.get(key), key };
      }
      if (!hit) continue;
      const src = text.slice(start, hit.end);
      // A capital in mid-sentence is a name ("Frequent Flyer", "Application Support").
      if (!caps && /^[A-Z]/.test(src) && src !== 'I' && !/^I(?=['’ ])/.test(src) && !startsSentence(text, start)) continue;
      if (!caps && hit.n && /[ -](?!I\b)[A-Z]/.test(src)) continue;
      let to = hit.to;
      if (to) {
        const keep = to[0] === '=' && to.length > 1;
        to = matchCase(src, keep ? to.slice(1) : to, caps);
        if (keep) { segs.push(to); to = PH_OPEN + (segs.length - 1) + PH_CLOSE; }
      }
      out += text.slice(pos, start) + to;
      pos = hit.end;
      i += hit.n;
      changed = true;
    }
    text = (out + text.slice(pos)).replace(/[ \t]{2,}/g, ' ');
    if (!changed) break;
  }
  return text;
}

// ── Numbers and comparisons ────────────────────────────────────────────────────

function applyMath(text, segs) {
  const keep = (s) => { segs.push(s); return PH_OPEN + (segs.length - 1) + PH_CLOSE; };
  const isNum = (i) => /^[$€£]?\d/.test(segs[+i] || '');
  const N = '(§P(\\d+)§)';

  // three → 3. Not inside "two-factor", not "twenty five" (left whole), not a name.
  text = text.replace(/(^|[\s(])([a-z]+)(?=[\s).,;:!?]|$)/g, (m, lead, w, at) => {
    const n = Object.prototype.hasOwnProperty.call(NUMBER_WORDS, w) && NUMBER_WORDS[w];
    if (!n) return m;
    const near = `${text.slice(Math.max(0, at - 12), at)} | ${text.slice(at + m.length, at + m.length + 14)}`;
    if (/(?:hundred|thousand|million|point|(?:twen|thir|for|fif|six|seven|eigh|nine)ty)\s\|/.test(near)) return m;
    if (/\| [\s-]*(?:hundred|thousand|million|billion|one|two|three|four|five|six|seven|eight|nine|half|thirds?|quarters?)\b/.test(near)) return m;
    return lead + keep(String(n));
  });

  const rules = [
    [`\\b(?:no|not) more than ${N}`, '≤'], [`\\bno greater than ${N}`, '≤'], [`\\bat (?:the )?most ${N}`, '≤'],
    [`\\b(?:a )?max(?:imum)?(?: of)? ${N}`, '≤'], [`\\bup to ${N}`, '≤'],
    [`\\b(?:no|not) (?:less|fewer) than ${N}`, '≥'], [`\\bat (?:the very )?least ${N}`, '≥'], [`\\b(?:a )?min(?:imum)?(?: of)? ${N}`, '≥'],
    [`\\b(?:more|greater|higher|larger) than ${N}`, '>'], [`\\b(?:less|fewer|lower|smaller) than ${N}`, '<'],
    [`\\b(?:approximately|approx|roughly|about|around|almost|nearly) ${N}`, '~'],
  ];
  for (const [re, sign] of rules) {
    text = text.replace(new RegExp(re, 'gi'), (m, num, i) => (isNum(i) ? keep(sign + num) : m));
  }
  // 5 or more → 5+, and "20% if not more" → 20%+
  text = text.replace(new RegExp(`${N}(%?),? (?:or more|or greater|or higher|or above|and up|and above|if not more|or over)\\b`, 'gi'),
    (m, num, i, pct) => (isNum(i) ? keep(`${num}${pct}+`) : m));
  text = text.replace(new RegExp(`${N} (?:or less|or fewer|or lower|or below)\\b`, 'gi'), (m, num, i) => (isNum(i) ? keep('≤' + num) : m));
  // between 5 and 10 → 5-10
  text = text.replace(new RegExp(`\\b(?:between|from) ${N} (and|to) ${N}`, 'gi'),
    (m, a, i, w, b, j, at) => (/^\d/.test(segs[+i]) && /^\d/.test(segs[+j])
      && !(/^from/i.test(m) && isChange(text, at, segs[+i], segs[+j])) ? keep(`${a}-${b}`) : m));
  text = text.replace(new RegExp(`${N} (?:%|percent)(?=[\\s.,;:!?)]|$)`, 'gi'), (m, num, i) => (isNum(i) ? keep(num + '%') : m));
  return text;
}

// ── Small grammar words ────────────────────────────────────────────────────────

// "for" goes everywhere (Ari, 2026-12-26), except where it is half of a term or a "no":
// "for loop", "used for", "not for", "for or against", "for sale".
const FOR_BEFORE = words('not never except used');
const FOR_AFTER  = words('loop loops or and against sale rent');
const NOT_VERB_S = words('is this its his class process access less address business always');

// is / are / am go everywhere, also in questions (Ari, 2026-12-26: robotic is fine):
// "she is turning 7" → "she turning 7". Kept only where nothing follows ("explain what it is").
// Runs last, because the passes before it use these words to see what a sentence says.
function dropIs(text) {
  const caps = isCaps(text);
  return text.replace(/(^|[\s(\u201c])(is|are|am)(?=[ \t]+[^\s.,;:!?)])[ \t]+/gi, (m, lead, w, at) => (
    !caps && /^[A-Z]/.test(w) && !startsSentence(text, at + lead.length) ? m : lead));
}

// "from 50 to 30" is a change, not a range, after a verb such as "reduce" in the same
// sentence, or when the second number is the smaller one.
const LEVEL_VERBS = 'reduc(?:e|es|ed|ing)|cut(?:s|ting)?|lower(?:s|ed|ing)?|decreas(?:e|es|ed|ing)|increas(?:e|es|ed|ing)|rais(?:e|es|ed|ing)|boost(?:s|ed|ing)?|bump(?:s|ed|ing)?|drop(?:s|ped|ping)?|shrink(?:s|ing)?|shrank|grow(?:s|n|ing)?|grew|rose|ris(?:e|es|ing|en)|fell|fall(?:s|ing|en)?|jump(?:s|ed|ing)?|scal(?:e|es|ed|ing)|resiz(?:e|es|ed|ing)|shorten(?:s|ed|ing)?|extend(?:s|ed|ing)?|upgrad(?:e|es|ed|ing)|downgrad(?:e|es|ed|ing)|updat(?:e|es|ed|ing)|adjust(?:s|ed|ing)?|improv(?:e|es|ed|ing)|go(?:es|ing|ne)?|went';
const MOVE_VERBS = 'mov(?:e|es|ed|ing)|cop(?:y|ies|ied|ying)|transfer(?:s|red|ring)?|export(?:s|ed|ing)?|import(?:s|ed|ing)?|sync(?:s|ed|ing)?|map(?:s|ped|ping)?|driv(?:e|es|ing)|drove|fly|flies|flying|flew|flights?|travel(?:s|ed|ing)?|walk(?:s|ed|ing)?|trains?|directions|routes?';
const sentenceBefore = (text, at) => text.slice(0, at).split(/[.;:!?\n]/).pop();
const hasVerb = (text, at, verbs) => new RegExp(`\\b(?:${verbs})\\b`, 'i').test(sentenceBefore(text, at));
function isChange(text, at, a, b) {
  const num = (s) => parseFloat(s.replace(/[^\d.]/g, ''));
  return num(b) < num(a) || hasVerb(text, at, `${LEVEL_VERBS}|${MOVE_VERBS}|${TURN_VERBS}`);
}

// "to" goes everywhere (Ari, 2026-12-28), like "for" and "is": "send an email to Ana" →
// "send email Ana". Two cases keep what it meant without the word: a range ("5 to 10" →
// "5-10") and a change from one thing into another ("English to French" → "English → French"),
// "from folder A to folder B" → "from folder A → folder B", "increase to 20" → "increase → 20"),
// because without it nobody can tell which way round it goes. Kept only where nothing follows
// ("someone to talk to"). Runs last, for the same reason as dropIs.
const TURN_VERBS = 'translat(?:e|es|ed|ing)|convert(?:s|ed|ing)?|chang(?:e|es|ed|ing)|switch(?:es|ed|ing)?|migrat(?:e|es|ed|ing)|renam(?:e|es|ed|ing)|port';
function dropTo(text, segs) {
  const caps = isCaps(text);
  const word = '[^\\s.,;:!?]+';
  text = text.replace(/\bnext to (?=\S)/gi, (m) => matchCase(m, 'beside ', caps));
  text = text.replace(/§P(\d+)§ to §P(\d+)§/gi, (m, i, j, at) => {
    if (/\bfrom $/i.test(text.slice(0, at)) && isChange(text, at, segs[+i], segs[+j])) return m;
    if (!/^[$€£]?\d[\d.,]*$/.test(segs[+i]) || !/^[$€£]?\d[\d.,]*%?$/.test(segs[+j])) return m;
    segs.push(`${segs[+i]}-${segs[+j]}`);
    return PH_OPEN + (segs.length - 1) + PH_CLOSE;
  });
  text = text.replace(new RegExp(`\\b((?:(?:${TURN_VERBS})(?: ${word}){1,5}?)|from ${word}) to (?=(${word}))`, 'gi'), (m, before, next) => (
    ACTIONS.has(next.toLowerCase()) ? m : `${before} → `));
  // Longer names, only after a verb of moving or changing: "report from the sales team to
  // the boss" could be anything, "move it from folder A to folder B" could not.
  text = text.replace(new RegExp(`\\bfrom(?: ${word}){2,4}? to (?=(${word}))`, 'gi'), (m, next, at) => (
    ACTIONS.has(next.toLowerCase()) || !hasVerb(text, at, `${MOVE_VERBS}|${LEVEL_VERBS}|${TURN_VERBS}`) ? m : m.replace(/ to $/i, ' → ')));
  // "increase to 20" must not read as "increase by 20".
  text = text.replace(new RegExp(`\\b((?:${LEVEL_VERBS})(?: ${word}){0,4}?) to (?=§P(\\d+)§)`, 'gi'), (m, before, i) => (
    /^[$€£]?\d/.test(segs[+i]) ? `${before} → ` : m));
  return text.replace(/(^|[\s(\u201c])to(?=[ \t]+[^\s.,;:!?)])[ \t]+/gi, (m, lead, at) => (
    !caps && /T/.test(m) && !startsSentence(text, at + lead.length) ? m : lead));
}

function trimGrammar(text) {
  // "that": which/that before a verb or pronoun. "that file" and "is that" stay.
  text = text.replace(/\b([a-z]+) that (?=([a-z']+))/gi, (m, prev, next) => {
    const p = prev.toLowerCase(), n = next.toLowerCase();
    if (ACTIONS.has(p) || /^(?:is|are|was|were|be|than|like|with|to|of|in|on|at|for|about|after|before|by|from|as|and|or|but|not|if|so|only|all|do|does|did|because)$/.test(p)) return m;
    const clause = /^(?:i|you|we|they|he|she|it|there|the|a|an|my|your|our|their|is|are|was|were|will|would|should|must|might|may|could|do|does|did|had)$/.test(n)
      || (/[a-z]{3,}s$/.test(n) && !/(?:ss|us|ness)$/.test(n) && !NOT_VERB_S.has(n));
    return clause ? `${prev} ` : m;
  });
  // who is / which are / that was, in the middle of a sentence
  text = text.replace(/\b([a-z]+),? (?:which|that|who) (?:is|are|was|were) (?=[a-z§])/gi, (m, prev) => (
    ACTIONS.has(prev.toLowerCase()) || /^(?:is|are|was|and|or|of|to|on|about|know|what)$/i.test(prev) ? m : `${prev} `));
  text = text.replace(/(^|[.!?]\s+|\n)however,? /gi, '$1But ');
  // "you will write" is an order: "write"
  text = text.replace(/\b(?:you will|you['’]ll) (?=([a-z]+))/gi, (m, v) => (ACTIONS.has(v.toLowerCase()) ? '' : m));
  text = text.replace(/ as well(?! as\b)(?=[\s.,;:!?)]|$)/gi, '');
  // it is / they are, at the start of a clause
  text = text.replace(/(^|[.!?,;:]\s+|\n)(?:it is|it['’]s|they are|they['’]re) (?=[a-z§])/gi, '$1');
  // should be / must be / will be stay except the padding "should"
  text = text.replace(/\b([a-z]+) should be (?=[a-z§])/gi, (m, prev) => (
    /^(?:what|who|where|when|why|how|which|i|it|and|or|but|there)$/i.test(prev) ? m : `${prev} `));
  text = text.replace(/\b([a-z]+) should (?=(?:not|have|include|contain|use|cover|focus)\b)/gi, (m, prev) => (
    /^(?:what|who|where|when|why|how|which|i|it|and|or|but)$/i.test(prev) ? m : `${prev} `));
  // of: "history of Rome" → "history Rome"
  text = text.replace(/\b([a-z]+) of (?=[a-z§])/gi, (m, head) => (HEADS.has(head.toLowerCase()) ? `${head} ` : m));
  // for
  text = text.replace(/ for (?:me|us)\b(?! to\b)/gi, '');
  text = text.replace(/(^|\n|\(|\S+ )for (?=([a-z§]+))/gi, (m, lead, next) => (
    FOR_BEFORE.has(lead.trim().toLowerCase()) || FOR_AFTER.has(next.toLowerCase()) ? m : lead));
  // 6 days a week → 6 days/week
  text = text.replace(/((?:§P\d+§ ?[a-z]*|\b(?:once|twice|times|hours|days|minutes)\b)) (?:an?|per|each) (day|week|month|year|hour|minute|second|night|person)\b/gi, '$1/$2');
  // and → "+", or just the comma when there is one or when a new order starts
  text = text.replace(/([,;:])\s+and (?=\S)/gi, '$1 ');
  text = text.replace(/(^|[.!?]\s+|\n)and (?=\S)/gi, '$1');
  text = text.replace(/(\S+) and (?=(\S+))/gi, (m, a, b, at) => {
    const before = text.slice(Math.max(0, at - 60), at + a.length);
    if (/\bbetween\b[^.!?,;]*$/i.test(before)) return m;                          // between A and B
    if (/§$/.test(a) && /^§/.test(b)) return m;                                  // product of 5 and 3
    if (/^[a-z]$/i.test(a.replace(/^\W+/, '')) || /^[a-z]\b(?!')/i.test(b) && b.replace(/\W/g, '').length === 1 && !/^(?:a|i)$/i.test(b)) return m; // x and y
    if (/^[A-Z]/.test(a) && /^[A-Z]/.test(b) && !isCaps(text)) return m;         // Johnson and Johnson
    return ACTIONS.has(b.toLowerCase().replace(/\W+$/, '')) ? `${a}, ` : `${a} ${PLUS} `;
  });
  return text.replace(/\bboth (?=[^.!?,;]* \u0002 )/gi, '');
}

// ── Delete filler words ────────────────────────────────────────────────────────

// Pronoun/padding words that routinely appear contracted. Deleting the bare word
// out of "it's" would strand an orphan "'s", so these swallow the suffix too.
const CONTRACTIBLE = new Set(['i', 'it', 'we', 'they', 'you', 'that', 'there', 'he', 'she', 'who', 'what']);
const CONTRACTION_SUFFIX = "(?:'|’)(?:s|re|ll|d|m|ve|t)";

// Words that say something on their own in the wrong company.
const QUALITY = words(`nice good great awesome amazing fantastic wonderful excellent brilliant lovely beautiful
  perfect ideal superb outstanding stellar terrific detailed comprehensive thorough extensive elaborate in-depth robust
  holistic seamless cutting-edge educational engaging compelling captivating delightful meaningful impactful insightful
  valuable useful helpful effective efficient powerful innovative professional polished refined creative unique special
  important crucial vital critical key main primary major significant crazy real right well
  fully completely entirely clearly often yet too again ${MORE_REMOVAL_WORDS}`);
const LINKING = words('is are was were be been being look looks looking feel feels sound sounds seem seems make makes made it them more most less least how as very so too become stay');
const NEGATION = /(?:^|\s)(?:not|never|no|nothing|without|cannot|hardly|barely|\w+n['’]t|dont|doesnt|isnt|cant|wont)(?:\s+(?:a|an|the|very|really|too|so|that|be|been|all|just|quite|even|enough))*\s*$/i;
const KEEP_PAIRS = /^(?:real (?:estate|time|world|life|data|number|numbers|user|users|name|person|people)|good (?:friday|will|faith)|key(?:s|words?| ?board)?-?(?:value|pair|pairs)|primary (?:key|keys|school|care|color|colors)|main (?:street|thread|menu|branch|function|character|characters)|major (?:league|key)|special (?:education|needs|characters?|forces)|critical (?:thinking|path)|professional (?:development|services)|creative (?:commons|writing)|well (?:known|done|being|water)|right (?:side|hand|angle|arm|leg|foot|eye|click|now|away|corner|third|half|wing|edge|column)|public key)\b/i;

function keepsMeaning(text, at, w) {
  const lw = w.toLowerCase();
  // "about it", "do it": the sentence breaks off without the pronoun.
  if (/^(?:it|them|me|us)$/.test(lw)) {
    return /\b(?:about|from|with|of|on|in|by|into|at|under|over|after|before|do|does|did|doing|like|than|between)\s+$/i.test(text.slice(Math.max(0, at - 10), at));
  }
  const before = text.slice(Math.max(0, at - 40), at), after = text.slice(at + w.length, at + w.length + 24);
  if (/^[A-Z]/.test(w) && /[a-z]/.test(w) && !/^(?:I|The|A|An|And|My|Your|Our|Their)$/.test(w) && !startsSentence(text, at)) return true; // a name
  // "i" and "A" as variable names: (i, j), array A, option A.
  if (w === 'i') return !/^(?:['’]|\s+(?:am|m|ve|have|had|want|wanna|need|would|will|can|could|should|must|may|might|do|don|did|didn|was|think|thought|like|love|know|feel|got|get|just|also|really|only|never|always|already|still|see|use|used|work|try|tried|hope|guess|mean|believe|find|found|make|made|say|said|tell|ask|asked|wish|go|went|write|run|wrote|read|look|live|give|gave|take|took|wonder|understand|then|first|now|plan|keep|buy|own|study|teach|learn|play|start|started|created|built|don['’]?t|can['’]?t|won['’]?t|cannot)\b)/i.test(after);
  if (w === 'A') return !/^\s+[a-z]/i.test(after) || (!startsSentence(text, at) && !isCaps(text));
  if (w === 'I') return /^\s*[,)\]=+*/|]/.test(after);
  if (lw === 'a') return !/^\s+[\w§"'“‘(*-]/.test(after);
  if (!QUALITY.has(lw)) return false;
  if (lw === 'ideal' && (/\b(?:principal|prime|maximal|an|the|proper)\s*$/i.test(before) || /^\s+(?:domain|gas|weight|point)/i.test(after))) return true;
  if (KEEP_PAIRS.test(w + after)) return true;
  if (NEGATION.test(before)) return true;
  if (lw === 'key' && /\b(?:primary|public|private|foreign|api|ssh|secret|access|encryption|license|composite|enter|escape|shift|arrow|a|the|any|this|that)\s*$/i.test(before) && !/^\s+[a-z]+s\b/i.test(after)) return true;
  if (lw === 'right') return !(/,\s*$/.test(before) && /^\s*\?/.test(after)) && !(startsSentence(text, at) && /^,/.test(after));
  if (/^\s+(?:is|are|was|were|of|should|must|will|can)\b/i.test(after)) return true; // a noun here: "the key is"
  if (lw === 'too') return /^\s+[a-z]/i.test(after);
  if (lw === 'again') return false;
  const prev = (before.match(/([\w'’]+)\s*$/) || [])[1];
  if (/^(?:more|most|less|least|how)$/i.test(prev || '')) return true;
  // "make it good", "is it useful?": the word is the point of the sentence
  return LINKING.has((prev || '').toLowerCase()) && !/^\s+[a-z§]/i.test(after.replace(/^\s+(?:and|or|but|for|to|than|in|on|at|as|when|if|because)\b/i, '.'));
}

// "Is coffee good for you?", "why is sleep important": here the adjective is the answer or the
// question, so cutting it leaves "Coffee you?". It says something when no noun follows it and
// the sentence has a verb such as "is" or "makes". Marked with a \u0003 behind it before "for" and "to" go,
// because "good for you" and "good coffee" look the same without them.
const SAYS = /(?:\b(?:is|are|was|were|am|be|been|being|looks?|looking|looked|feels?|felt|sounds?|seems?|seemed|makes?|made|making|finds?|found|considers?|considered|becomes?|became|stays?|keeps?|gets?|got)\b|\w['’](?:s|re|t)\b)/i;
const NO_NOUN = words(`for to in on at as when if because than about with of from by during while so that which who whom whose
  before after since until unless among between against without within over under through across what why how where whether
  a an the my your our their his her its this these those i you we they he she it is are was were do does did can could should
  would will and or but not enough today now then compared vs`);
function noNounAfter(rest) {
  const r = rest.replace(/^[ \t]+/, '');
  if (!r || /^[.?!;:)\n\u201d"]/.test(r)) return true;
  const join = r.match(/^(?:,[ \t]*(?:and |or |but )?|(?:and|or|but) )/i);
  const [, w, after] = r.slice(join ? join[0].length : 0).match(/^([\w'’-]*)([\s\S]*)$/);
  if (!w) return !/^§/.test(r.slice(join ? join[0].length : 0)); // "good §P1§" is code or a number
  if (NO_NOUN.has(w.toLowerCase())) return true;
  if (!join) return false;
  // "engaging, creative story" has a noun at the end; "safe and effective for dogs" has none.
  return noNounAfter(after);
}
let qualityRe = null;
function markQuality(text, segs) {
  qualityRe ||= new RegExp(`(?<![\\w§/\\\\-])(?:${[...QUALITY].filter((w) => !/ly$|^(?:often|yet|too|again|right)$/.test(w)).sort((a, b) => b.length - a.length).join('|')})(?![\\w§/\\\\]|-\\w|['’][a-z])`, 'gi');
  return text.replace(qualityRe, (w, at, all) => (
    // "a creative job or a stable one": the choice is between the adjectives
    /^ [\w'’-]+ or (?:an?|the) /i.test(all.slice(at + w.length)) || /\bor (?:an?|the) $/i.test(all.slice(0, at))
    || SAYS.test(sentenceBefore(all, at)) && noNounAfter(all.slice(at + w.length).replace(/^ §P(\d+)§/, (m, i) => (segs[+i] === 'vs' ? ' vs' : m))) ? `${w}\u0003` : w));
}

let fillerRe = null;
function deleteFillers(text) {
  if (!fillerRe) {
    const parts = [...new Set(FILLERS)].sort((a, b) => b.length - a.length).map((f) => {
      const esc = f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      // Contractible pronouns consume their contraction suffix so no "'s" is orphaned.
      return CONTRACTIBLE.has(f) ? `${esc}(?:${CONTRACTION_SUFFIX})?` : esc;
    });
    fillerRe = new RegExp(`(?<![\\w§/\\\\-])(?:${parts.join('|')})(?![\\w§/\\\\\\u0003]|-\\w|['’][a-z])`, 'gi');
  }
  // "robust, simple" → "simple": an adjective that goes takes its comma along.
  return text.replace(fillerRe, (w, at, all) => {
    if (keepsMeaning(all, at, w)) return w;
    return QUALITY.has(w.toLowerCase()) && !/ly$/i.test(w) && all[at + w.length] === ',' && /[a-z§]\s$/i.test(all.slice(0, at)) ? '\u0001' : ' ';
  }).replace(/\u0001,/g, ' ').replace(/\u0003/g, '');
}

// ── Apply structural compression rules (from prompt-rules-db.js) ──────────────

function applyCompressionRules(text) {
  for (const rule of COMPRESSION_RULES) {
    text = text.replace(rule.pattern, rule.replacement);
  }
  return text;
}

// ── Fix whitespace and punctuation ────────────────────────────────────────────

function cleanupText(text) {
  // Orphaned contraction suffixes left behind when a neighbouring word was
  // deleted ("it's" → " 's"). Swept independently of the contraction-aware
  // matcher so debris from any pass gets cleared.
  text = text.replace(/(^|\s)['’](?:s|t|re|ll|d|m|ve)\b/gi, '$1');

  // Punctuation debris left where words were deleted.
  text = text.replace(/\s+([,.!?;:])(?=\s|$|[,.!?;:)])/g, '$1'); // " ," → ",", not " .env"
  text = text.replace(/[,;:]\s*\)/g, ')').replace(/\(\s*(?:[,;]\s*)?\)/g, '');
  text = text.replace(/(^|[,;:.!?(]\s*|\n)\u0002 (?=\S)/g, '$1').replace(/ \u0002(?=\s*(?:[,.!?;:)]|$))/gm, '').replace(/\u0002/g, '+');
  text = text.replace(/([,.!?;:])(?!\.\.)([,.!?;:])+/g, '$1'); // ",." → ","
  text = text.replace(/([,;:])\s*$/gm, '');               // trailing comma on a line
  text = text.replace(/^\s*([-*+]|\d+[.)])\s*[,;:]+\s*/gm, '$1 '); // "- , foo" → "- foo"
  text = text.replace(/^\s*[,;:]+\s*/gm, '');             // line starting with punctuation
  text = text.replace(/^\s*[.!?]+\s*/gm, '');             // line starting with a stray stop
  text = text.replace(/(^|[.!?]\s+)[,;]\s*/g, '$1');

  // Whitespace normalisation — last, so earlier passes cannot reintroduce gaps.
  text = text.split('\n').map(l => l.replace(/[ \t]{2,}/g, ' ').trim()).join('\n');
  text = text.replace(/\n{3,}/g, '\n\n');

  // Recapitalize sentence starts.
  text = text.replace(/(^|[.!?]\s+|[.!?:]\n|\n\n|\n(?:[-*•]|\d+[.)]) )([a-z])/g, (_, pre, ch) => pre + ch.toUpperCase());
  text = text.replace(/(\n\d+\. [^\n]*\n)([a-z])/g, (_, pre, ch) => pre + ch.toUpperCase()); // the text after a list of steps
  return text.trim();
}

// ── Main pipeline ──────────────────────────────────────────────────────────────

function optimizePrompt(text) {
  const minChars = (GENERATOR_GUIDANCE && GENERATOR_GUIDANCE.minLengthToOptimize) || 5;

  if (!text || text.length < minChars) return (text || '').trim();

  const { text: safe, segs } = protect(text);        // 1. protect
  let out = fixTypos(safe);                           // 2. spelling
  out = wipePreamble(out);                            // 3. greeting + opener
  out = numberSteps(out);                             // 4. first/then/finally → 1. 2. 3.
  out = applySwaps(out, segs);                        // 5. phrases: shorter, symbol, or gone
  out = applyCompressionRules(out);                   // 6. structural compression
  out = applyMath(out, segs);                         // 7. numbers and comparisons
  out = markQuality(out, segs);                       //    adjectives that carry the meaning
  out = trimGrammar(out);                             // 8. and, for, is, that
  out = deleteFillers(out);                           // 9. filler words
  out = applySwaps(out, segs);                        //    phrases the passes above brought together
  out = dropIs(out);                                  //    is, are, am
  out = dropTo(out, segs);                            //    to
  out = cleanDebris(out);                             // 10. leftovers
  out = cleanupText(out);
  out = restore(out, segs);
  if (/^\s*[A-Z]/.test(text) && /^[a-z]/.test(out) && !text.trim().startsWith(out.split(/\s/)[0])) out = out[0].toUpperCase() + out.slice(1);

  // There is no "too much was removed" revert. The only guard is never returning nothing.
  if (!out.trim()) return text.trim();
  return out;
}

// ── Savings calculations ───────────────────────────────────────────────────────

function calculateSavings(original, optimized) {
  const words    = t => (t.trim().match(/\S+/g) || []).length;
  const origW    = words(original);
  const optW     = words(optimized);
  const removed  = Math.max(0, origW - optW);

  const origTok  = countTokens(original);
  const optTok   = countTokens(optimized);
  const tokSaved = Math.max(0, origTok - optTok);
  const pctOff   = origTok > 0 ? Math.round((tokSaved / origTok) * 100) : 0;

  const energyWh = tokSaved * WH_PER_TOKEN;
  const waterL   = energyWh * KWH_PER_WH * LITERS_WATER_PER_KWH;
  const co2g     = energyWh * KWH_PER_WH * G_CO2_PER_KWH;

  return {
    originalWords:    origW,
    optimizedWords:   optW,
    wordsRemoved:     removed,
    percentReduction: pctOff,
    originalTokens:   origTok,
    optimizedTokens:  optTok,
    tokensSaved:      tokSaved,
    energySavedWh:    energyWh,
    waterSavedLiters: waterL,
    co2SavedGrams:    co2g,
  };
}

function getOptimizationStats(text) {
  const optimized = optimizePrompt(text);
  const stats     = calculateSavings(text, optimized);
  return { optimized, stats };
}

// ── Expose API ─────────────────────────────────────────────────────────────────

window.EcoPromptOptimizer = {
  optimizePrompt,
  calculateSavings,
  getOptimizationStats,
  findTypos,
  typoSlips,
  protectSensitiveSegments,
  restoreSensitiveSegments,
};
