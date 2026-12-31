// lib/light-tip.js
// The lighter model tip: when a prompt is clearly simple, suggest the AI's fast model.
// The desktop app vendors this file unchanged (npm run sync:optimizer).
//
// Long "thinking" uses about 13 times the energy of a standard answer (0.31 against 3.91 Wh in
// one published estimate: devsustainability.com/p/energy-use-of-ai-inference-estimates).
// A wrong tip costs a second try, so it shows only for short questions of a known simple kind,
// and never for health, law, money or safety. It never changes the prompt, is not counted in
// the savings, and does not know which model is in use. The prompt is not saved, logged or sent.
(function () {

const TIP = 'Looks simple. Try the fast model with thinking off: thinking can use over 10 times the energy (estimate).';
const MAX_WORDS = 20;

const POLITE = /^(hi|hello|hey|please|thanks|quick question|(can|could|would|will) you|do you know|i (want|need|would like) to know|i was wondering|tell me|explain( to me)?|kindly)\b[\s,.!:]*(there\b[\s,.!:]*)?/i;
const SIMPLE = /^(what(['’]s| is| are| was| were| does| do| did| the| year| day| time| color| colour)\b|who(['’]s| is| are| was| were| \w+ed| wrote| won| made)\b|when(['’]s| is| are| was| were| did| does| do)\b|where(['’]s| is| are| was| were| did| does| do| can)\b|which (country|city|planet|year|animal|language|state)\b|how (many|much|long|far|old|tall|big|often|high|deep|fast|do you (spell|say|pronounce))\b|define\b|translate\b|proofread\b|(fix|correct|check) (the |my |this )*(grammar|spelling)\b)/i;
// Needs real thinking, or current facts.
const HARD = /\b(why|prove|proof|derive|analy[sz]e|analysis|evaluate|assess|critique|compare|comparison|difference|versus|vs|pros and cons|trade-?offs?|best|better|worst|should|recommend|advice|plan|strategy|design|build|implement|optimi[sz]e|calculate|solve|equation|integral|derivative|probability|theorem|algorithm|debug|research|sources|latest|current|today|news|step[- ]by[- ]step|detail(s|ed)?|in[- ]depth|if|write|essay|implications?|impacts?|effects?|causes?|argument|wrong|problem|bug)\b/i;
// A mistake here can hurt someone.
const CAREFUL = /\b(medic\w*|medication|drugs?|pills?|dos(e|es|age)|symptoms?|pain|doctor|disease|cancer|pregnan\w*|allerg\w*|poison\w*|toxic|overdose|suicid\w*|self[- ]harm|kill|die|dying|blood|heart|fever|infection|vaccin\w*|ibuprofen|acetaminophen|tylenol|aspirin|insulin|alcohol|legal|illegal|law|laws|lawyer|court|contract|sue|visa|immigration|tax|taxes|invest\w*|stocks?|loan|mortgage|debt|insurance|bleach|ammonia|chemicals?|electrical|wiring|voltage|gas leak|explosi\w*|emergency|safe|safely|safety|eat|eating|food|fridge|freezer|raw|undercooked|mushrooms?|landlord|tenant|rights|unsafe|dangerous)\b/i;
// A question about the person's own life deserves more care than a quick fact.
const PERSONAL = /^(what|who|when|where|which|how)\b.*\b(i|me|my|mine|we|us|our)\b/i;
const CODE = /```|[{};<>]|=>|\b(code|script|function|regex|sql|html|css|json|python|javascript|java|rust|bash|api)\b/i;

/** The tip for this prompt, or '' when it should stay hidden. Looks at what the user wrote. */
function tip(original) {
  let text = String(original || '').trim();
  for (let i = 0; i < 6 && POLITE.test(text); i++) text = text.replace(POLITE, '');
  if (!text || /\n/.test(text) || text.split(/\s+/).length > MAX_WORDS) return '';
  if ((text.match(/\?/g) || []).length > 1) return '';
  if (!SIMPLE.test(text) || HARD.test(text) || CAREFUL.test(text) || PERSONAL.test(text) || CODE.test(text)) return '';
  return TIP;
}

/** Show or hide the tip in `el`. */
function show(el, original) {
  el.textContent = tip(original);
  el.hidden = !el.textContent;
}

window.EcoLightTip = { TIP, tip, show };
})();
