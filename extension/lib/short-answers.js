// lib/short-answers.js
// "Ask for short answers": adds one line to an optimized prompt. Off until the user turns it on.
// The desktop app vendors this file unchanged (npm run sync:optimizer).
//
// This is NOT part of the optimizer: optimizePrompt() never adds the line, and the tokens-saved
// numbers and shared counts always use the optimizer's text without it. We never read the AI's
// answer, so we make no claim about how much shorter it was.
(function () {

const LINE = 'Answer briefly. No intro or recap.';
const ADDED = 'Asks for a shorter answer, which usually uses less energy (estimate). Not counted in the savings.';

// The user wants length or detail.
const DETAIL = /\b(essays?|articles?|detail(s|ed)?|in[- ]depth|step[- ]by[- ]step|thorough(ly)?|comprehensive(ly)?|elaborate|long(er)?|full|complete(ly)?|everything|extensive(ly)?|deep dive|walk me through|report|chapters?|paragraphs?|pages?|tutorial|guide|lesson plan|expand|at least)\b/i;
const LENGTH = /\b(\d[\d,]*|one|two|three|four|five|six|seven|eight|nine|ten)[- ]*(words?|characters?|sentences?|paragraphs?|pages?|minutes?|bullets?)\b/i;
// Already asks for a short answer.
const SHORT = /\b(brief(ly)?|short(er|ly)?|concise(ly)?|tl;?dr|succinct(ly)?|in a nutshell|one[- ](word|line|liner)|quick(ly)? answer|(only|just) (the )?(answer|result|output|number|name)|no (intro|recap|explanation))\b/i;
const CODE = /```|\b(code|coding|script|function|program|debug|refactor|compile|regex|sql|html|css|json|yaml|python|javascript|typescript|java|rust|bash|api|unit tests?|component|algorithm)\b|\bc\+\+|\bc#|[{};]\s*$|=>|<\/?[a-z]+>/im;
const CREATIVE = /\b(story|stories|poem|poems|poetry|lyrics|song|novel|fiction|screenplay|speech|dialogue|haiku|limerick|blog|caption|slogan|tagline|cover letter|resume|cv|e-?mails?|letter|post|tweet|rewrite|rephrase|proofread|translate|translation|image|picture|photo|logo|draw|illustration|video|role[- ]?play|brainstorm|draft|compose|write)\b/i;

const ENGLISH = new Set('the what how why which who when where is are can could should would does did explain this that these with my your and of from tell give compare between difference best have i'.split(' '));
const OTHER = new Set('der die das und ist nicht ein eine wie el los las que por para una es cómo qué le les des une est pourquoi comment il che di per come un het een van voor não uma como o os del'.split(' '));

function isEnglish(text) {
  const letters = text.match(/\p{L}/gu) || [];
  if (!letters.length) return false;
  if (letters.filter((c) => c > '\u007f').length / letters.length > 0.05) return false;
  const words = text.toLowerCase().match(/[\p{L}']+/gu) || [];
  const hits = (set) => words.filter((w) => set.has(w)).length;
  return hits(ENGLISH) > 0 && hits(ENGLISH) > hits(OTHER);
}

/** Why the line is not added to this prompt, or '' when it is. Looks at what the user wrote. */
function skipReason(original) {
  const text = String(original || '').trim();
  if (!text) return 'the prompt is empty';
  if (SHORT.test(text)) return 'your prompt already asks for a short answer';
  if (CODE.test(text)) return 'your prompt looks like it is about code';
  if (CREATIVE.test(text)) return 'your prompt asks for writing or a picture';
  if (DETAIL.test(text) || LENGTH.test(text)) return 'your prompt asks for detail or a length';
  if (!isEnglish(text)) return 'it works in English only for now';
  return '';
}

// One-line prompts stay on one line, because a one-line text box drops line breaks.
function join(prompt) {
  if (!prompt.includes('\n')) {
    if (/[.?!]$/.test(prompt)) return `${prompt} ${LINE}`;
    if (/(^|\s)[A-Za-z0-9'’-]+$/.test(prompt)) return `${prompt}. ${LINE}`;
  }
  return `${prompt}\n\n${LINE}`;
}

/** { text, note }: the prompt to show, copy and insert, and a sentence for the user ('' when off). */
function apply(original, optimized, on) {
  if (!on || !optimized) return { text: optimized, note: '' };
  const why = skipReason(original);
  return why ? { text: optimized, note: `Short answer line not added: ${why}.` } : { text: join(optimized), note: ADDED };
}

window.EcoShortAnswers = { LINE, apply, skipReason };
})();
