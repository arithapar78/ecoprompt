// lib/task-check.js
// Two hints about the prompt itself, from word rules on this computer:
//   bigJob   video, many images and long agent jobs use far more than a chat answer
//   missing  one missing detail that often leads to a second try
// The desktop app vendors this file unchanged (npm run sync:optimizer). Hints never change the
// prompt and are never counted as savings, because we cannot know what they changed.
(function () {

const MAKE = '\\b(?:make|create|generate|produce|render|animate)\\b';
const VIDEO = new RegExp(`${MAKE}.{0,60}\\b(?:videos?|animations?|movie|film clip|clip)\\b`, 'i');
const ABOUT_VIDEO = /\b(videos?|animation|movie|clip)\s+(scripts?|ideas?|titles?|descriptions?|captions?|outlines?|games?|topics?|player|review)\b|\b(scripts?|ideas?|titles?|descriptions?|captions?|outline|storyboard|summary|transcript|list|plan) (for|of|about)\b/i;
const IMAGES = new RegExp(`${MAKE}.{0,30}\\b(?:[4-9]|[1-9]\\d+|four|five|six|seven|eight|nine|ten|dozens?|many|lots of)\\b.{0,30}\\b(?:images?|pictures?|photos?|logos?|drawings?|illustrations?)\\b`, 'i');
const AGENT = /\b(build|create|make|code|write|develop)\b.{0,40}\b(entire|whole|full|complete|full-?stack)\b.{0,30}\b(apps?|applications?|websites?|sites?|games?|programs?|platforms?|codebase|software)\b|\b(refactor|rewrite|migrate|audit|review)\b.{0,30}\b(entire|whole|full|all)\b.{0,25}\b(codebase|project|repo(sitory)?|app|code)\b|\b(do|run|start|use)\b.{0,20}\bdeep research\b/i;

const BIG = {
  video: 'Making a video can use hundreds of times more than a chat answer (estimate). Try one short, low-quality draft first.',
  images: 'Each image can use a few times more than a chat answer (estimate). Try one or two first, then ask for the rest.',
  agent: 'A long job like this can use hundreds of times more than a chat answer (estimate). Try one small part first.',
};
function bigJob(original) {
  const text = String(original || '');
  if (VIDEO.test(text) && !ABOUT_VIDEO.test(text)) return BIG.video;
  if (IMAGES.test(text)) return BIG.images;
  return AGENT.test(text) ? BIG.agent : '';
}

const LENGTH = /\b(\d[\d,]*|one|two|three|four|five|six|seven|eight|nine|ten|a|few|couple)[- ]*(of )?(words?|characters?|sentences?|paragraphs?|pages?|minutes?|bullets?( points?)?|lines?|points?)\b|\b(short(er)?|brief(ly)?|concise(ly)?|long(er)?|tl;?dr|one-pager)\b/i;
const WRITING = /\b(write|draft|compose|create|give me|make)\b.{0,40}\b(essay|article|story|speech|blog( post)?|report|summary)\b|^\W*(please )?(summari[sz]e)\b/i;
const LANGUAGE = /\b(in|to|into|from|→)\s+(\w+\s+)?(english|spanish|french|german|italian|portuguese|chinese|mandarin|cantonese|japanese|korean|arabic|hindi|urdu|punjabi|bengali|gujarati|tamil|telugu|marathi|russian|ukrainian|polish|dutch|swedish|norwegian|danish|finnish|greek|turkish|hebrew|persian|farsi|vietnamese|thai|tagalog|indonesian|malay|swahili|latin|[a-z]+ish|[a-z]+ese)\b/i;
const PROGRAM = /\b(write|create|make|build|give me)\b.{0,30}\b(functions?|scripts?|class|algorithm)\b/i;
const OTHER_SCRIPT = /\b(video|youtube|movie|play|podcast|tiktok|sales|call|phone|speech|math|trig\w*|dance) (functions?|scripts?|class)\b|\b(scripts?|class) (for|about) (a |my |the )?(video|movie|play|podcast|youtube|call|film|tiktok|students?)\b/i;
const CODE_NAME = /\b(python|javascript|js|typescript|ts|java|kotlin|swift|rust|go|golang|ruby|php|perl|r|matlab|scala|bash|shell|powershell|sql|html|css|c|lua|dart|excel|google sheets|apps script|vba|react|node(\.?js)?|scratch)\b|c\+\+|c#|```/i;

/** One missing detail, or ''. */
function missing(original) {
  const text = String(original || '');
  if (/\btranslate\b/i.test(text)) return LANGUAGE.test(text) ? '' : 'Say which language you want, so you get it right the first time.';
  if (PROGRAM.test(text) && !OTHER_SCRIPT.test(text)) return CODE_NAME.test(text) ? '' : 'Say which programming language you want, so you get it right the first time.';
  if (WRITING.test(text) && !LENGTH.test(text)) return 'Add a length, such as “about 150 words”, so you don’t need a second try.';
  return '';
}

window.EcoTaskCheck = { bigJob, missing };
})();
