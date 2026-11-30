import { excludedContextRanges } from './readingContextVocabulary.js';
import { normalizeUnicodeForPatternMatch } from './utils.js';

// These words frame a request for guidance. The same distinction keeps open
// questions open and prevents a shared opener from authorizing a private note.
const FRAMING_WORDS = new Set((
  'a about after all am an and any are as at be because been before being between both but by can could did do does doing during each for from had has have having he her hers herself him himself his how i if in into is it its itself may me might mine most must my myself of on or other our ours ourselves she should so some than that the their theirs them themselves then there these they this those to us was we were what when where whether which while who whom whose why will with without would you your yours yourself yourselves ' +
  'advice approach ask asking best better consider current day days feel find focus get give guidance help keep know look make need next now one option options perspective plan practical preparation prepare preparing question reading reflect reflection related right simple small something step steps situation support take today tomorrow want week ' +
  'ahead anything attention aware back blocking bring card cards challenge check choice choices choose clarity closer comes coming consideration daily deal decision deserves direction emerging energy energetic fit fits forward future general go going grounded happen happening happens hear here hold holding insight learn lesson let lies little matter matters meant message mind missing month more navigate needs notice offering open over overlooking path pattern pay please progress really say see seeing season stand stay thing things time together trying two understand warrants way ' +
  'no nor not never neither either cannot also just ' +
  'choosing compare comparison decide deciding differently else expect feels headed heading important like opportunities opportunity proceed put start unstuck weigh ' +
  'al ante como cómo con de del desde donde el ella ellas ellos en entre es esta este esto ha hay la las lo los me mi mis nos nosotros nuestra nuestro para pero podemos por puedo que qué se si sin sobre son su sus te tengo tu tus un una unas unos usted ustedes yo ' +
  '私 私たち あなた です ます する いる ある どう どの よう いい ください たい ため こと 準備'
).split(' '));

const subjectSegmenter = typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter('und', { granularity: 'word' }) : null;

function* subjectTokens(text) {
  // Preserve indexes in the original text for budgeted excerpts. Scripts
  // without spaces need word boundaries before case/compatibility folding.
  const tokens = subjectSegmenter
    ? subjectSegmenter.segment(text)
    : text.matchAll(/[\p{Script=Katakana}ー]+|\p{Script=Han}+|\p{Script=Hiragana}+|[\p{L}\p{M}\p{N}]+(?:['’][\p{L}\p{M}]+)*/gu);
  for (const token of tokens) {
    if (token.isWordLike === false) continue;
    const word = normalizeUnicodeForPatternMatch(token.segment ?? token[0]).toLowerCase()
      .replace(/[’‘ʼ＇]/gu, "'").replace(/'(?:s|re|ve|m|ll|d)$/u, '');
    if (!/[\p{L}\p{N}]/u.test(word) || /^\p{Script=Hiragana}$/u.test(word) || word.endsWith("n't") || FRAMING_WORDS.has(word)) continue;
    yield { word, index: token.index };
  }
}

// Compare complete words and their regular plurals. Generating the plural
// retains both movie/movies and story/stories without guessing a singular.
function regularPlural(word) {
  if (!/^[a-z]+$/u.test(word)) return word;
  if (/[^aeiou]y$/u.test(word)) return word.slice(0, -1) + 'ies';
  return word + (/(?:s|x|z|ch|sh)$/u.test(word) ? 'es' : 's');
}

function affirmativeText(text) {
  let result = '';
  let end = 0;
  for (const range of excludedContextRanges(text).sort((a, b) => a.start - b.start)) {
    result += text.slice(end, range.start) + ' ';
    end = Math.max(end, range.end);
  }
  return result + text.slice(end);
}

export function readingSubjectWords(text) {
  const words = new Set();
  for (const { word } of subjectTokens(questionSubjectText(affirmativeText(text)))) {
    words.add(word);
    words.add(regularPlural(word));
  }
  return words;
}

export function findReadingSubjectOffset(text, questionWords) {
  for (const { word, index } of subjectTokens(text)) {
    if (questionWords.has(word) || questionWords.has(regularPlural(word))) return index;
  }
  return -1;
}

// A move, a picture or a talk can be the subject of the reading. Treat them
// as framing only in expressions such as "move forward" or "bigger picture".
const FRAMING_PHRASES = new RegExp('\\b(?:' + [
  /mov(?:e|ing) (?:forward|in the same direction)|next (?:best )?move/.source,
  /make (?:it|this|things) work|work on (?:this|things)|on the same page|dynamics? between us/.source,
  /(?:the )?next few (?:days|weeks)|on the horizon|bigger picture/.source,
  /paying attention|tell (?:me|us)|talk about/.source
].join('|') + ')\\b', 'giu');

function questionSubjectText(text) {
  return text.replace(FRAMING_PHRASES, ' ');
}

// Energy is everyday coach wording across topics. A spiritual subject such
// as "chakra" or "spiritual practice" still supplies its own evidence.
export function questionTextForTopicScoring(text) {
  return text.replace(/\b(?:energy|energetic)\b/giu, ' ');
}

// Infer a hint only from the head of a direct request. A word later in the
// question may describe another person's action ("when the judges compare me").
const REQUEST_LEAD = /^(?:(?:(?:how|what|when|where|why|which) )?(?:can|could|should|would|do|might) (?:i|we|you)|what (?:can|could|might|would) help (?:me|us)|what(?: is|'s| are)?|i(?:'d like| would like| want| need))\s+/u;
const DELIVERY_LEAD = /^(?:help (?:me|us)(?: to)?|(?:give|show|offer) (?:me|us)|suggest)\s+/u;
const NEGATIVE_LEAD = /^(?:(?:i |we )?(?:do not|don't|never)(?: (?:want|need))?|not|no|avoid|skip|without|instead of)\s+/u;
const HELP_FORMS = [
  ['reflection', /^(?:reflect(?:ing)?|reflections?)\b/u],
  ['comparison', /^(?:compar(?:e|ing|isons?)|(?:choose|decide|pick) (?:between|whether)|(?:choose|pick) .+ or |weigh (?:my|our|the|these) (?:options|choices)|trade[ -]?offs?)\b/u],
  ['action', /^(?:(?:next|one|simple|small|first|practical|manageable) steps?|steps? (?:can|could|should) i take)\b/u],
  ['preparation', /^(?:prepare|preparing|preparation|rehearse)\b/u],
  ['perspective', /^(?:perspective|make sense of|understand|reframe)\b/u]
];

function requestedHelpFrom(text) {
  const requested = new Set();
  for (const sentence of text.split(/[.!?;\n]+|\s+(?:but|instead(?! of\b))\s+|\s+(?=(?:without|instead of)\s)/u)) {
    let declined = false;
    for (const item of sentence.split(',')) {
      let clause = item.trim().replace(/\s+/gu, ' ').replace(/^(?:and|or) /u, '');
      // A bare list item shares the preceding veto. An independent request resets it.
      if (REQUEST_LEAD.test(clause) || DELIVERY_LEAD.test(clause) || /^(?:please|just|actually) /u.test(clause)) declined = false;
      clause = clause.replace(/^(?:(?:please|just|actually|instead(?! of\b)) )+/u, '');
      const direct = REQUEST_LEAD.test(clause) || DELIVERY_LEAD.test(clause) || /^(?:compare|reflect|prepare|reframe)\b/u.test(clause);
      const goal = clause.replace(REQUEST_LEAD, '').replace(/^please\s+/u, '');
      declined ||= NEGATIVE_LEAD.test(goal);
      if (!direct && !declined) continue;
      const objects = declined ? goal.replace(NEGATIVE_LEAD, '').split(/\s+(?:or|and)\s+/u) : [goal];
      for (const object of objects) {
        const head = object.replace(/^(?:(?:most )?need to |you to |to )/u, '').replace(DELIVERY_LEAD, '')
          .replace(/^(?:better|best|my|our|the|a|an|some|any|another)\s+/u, '');
        const kind = /^should (?:i|we)\b.+\bor\b/u.test(clause) ? 'comparison'
          : /^what (?:can|could|should) (?:i|we) do\b/u.test(clause) ? 'action'
          : HELP_FORMS.find(([, pattern]) => pattern.test(head))?.[0];
        if (!kind) continue;
        requested.delete(kind);
        if (!declined) requested.add(kind);
      }
    }
  }
  return [...requested].at(-1) || null;
}

export function describeReadingQuestion(text = '') {
  if (!text.trim()) return { questionDisposition: 'absent', requestedHelp: null };
  const positive = affirmativeText(text).toLowerCase().replace(/[’‘ʼ＇]/gu, "'");
  const open = subjectTokens(questionSubjectText(positive)).next().done;
  return { questionDisposition: open ? 'open' : 'specific', requestedHelp: requestedHelpFrom(positive) };
}
