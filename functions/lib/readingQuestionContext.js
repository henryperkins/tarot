import { excludedContextRanges } from './readingContextVocabulary.js';
import { normalizeUnicodeForPatternMatch } from './utils.js';

// Only complete requests for general guidance defer to another source. An
// unfamiliar noun, proper name, or language is sufficient reason to keep the
// question in charge. Trailing content must never be swallowed by a prefix.
const OPEN_FORMS = [
  /^(?:any|some|general|a little|what)?\s*(?:guidance|insight|advice|direction|clarity|message)(?: for me)?$/,
  /^what (?:should|can|could) i (?:focus on|consider|reflect on|do(?: about (?:this|that|it))?|know|pay attention to|keep in mind)(?: to feel grounded)?$/,
  /^what do i (?:most )?need to (?:know|hear|understand)(?: about (?:my current situation|this decision))?$/,
  /^what pattern is emerging for me$/,
  /^what (?:do the cards (?:want me to know|have to say)|is going on|lies ahead|comes next|needs my attention|would help me|needs a one card check in|lesson am i meant to learn from this challenge)$/,
  /^what energy (?:should i bring|should i focus on|do i need)$/,
  /^what(?: is|'s) (?:blocking my progress|my next step|next)$/,
  /^what (?:lesson is this situation offering me|is one step i can take(?: to move forward)?)$/,
  /^how (?:can|could|should) i (?:move forward|deal with (?:this|that|it)|navigate (?:this|this situation))$/,
  /^(?:what|which) (?:path|option|direction) should i (?:choose|take)$/,
  /^(?:what|which) (?:path|option|direction) fits(?: best)?$/,
  /^(?:what|which) (?:path|option|direction) (?:deserves|needs|warrants) (?:my |more |closer )?(?:attention|consideration)$/,
  /^(?:a |an )?(?:general|open|daily) reading$/
];

// These describe asking for help. They cannot, on their own, connect a
// background note to a subject outside the editorial topic vocabulary.
const FRAMING_WORDS = new Set((
  'a about after all am an and any are as at be because been before being between both but by can could did do does doing during each for from had has have having he her hers herself him himself his how i if in into is it its itself may me might mine most must my myself of on or other our ours ourselves she should so some than that the their theirs them themselves then there these they this those to us was we were what when where whether which while who whom whose why will with without would you your yours yourself yourselves ' +
  'advice approach ask asking best better consider current day days feel find focus get give guidance help keep know look make need next now one option options perspective plan practical preparation prepare preparing question reading reflect reflection related right simple small something step steps situation support take today tomorrow want week ' +
  'no nor not never neither either cannot also just ' +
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
    if (word.length < 2 || !/\p{L}/u.test(word) || word.endsWith("n't") || FRAMING_WORDS.has(word)) continue;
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
  for (const { word } of subjectTokens(affirmativeText(text))) {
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

// "What energy should I bring to my audition?" uses an ordinary question
// opener. An explicit spiritual subject elsewhere in the question still counts.
export function questionTextForTopicScoring(text) {
  return text.replace(/\bwhat (?:kind of )?energy (?=(?:should|could|can|do|might) i\b)/giu, '');
}

// Infer a hint only from the head of a direct request. A word later in the
// question may describe another person's action ("when the judges compare me").
const REQUEST_LEAD = /^(?:(?:(?:how|what|when|where|why|which) )?(?:can|could|should|would|do|might) (?:i|we|you)|what (?:can|could|might|would) help (?:me|us)|what(?: is|'s| are)?|i(?:'d like| would like| want| need))\s+/u;
const DELIVERY_LEAD = /^(?:help (?:me|us)(?: to)?|(?:give|show|offer) (?:me|us)|suggest)\s+/u;
const NEGATIVE_LEAD = /^(?:(?:i |we )?(?:do not|don't|never)(?: (?:want|need))?|not|no|avoid|skip|without|instead of)\s+/u;
const HELP_FORMS = [
  ['reflection', /^(?:reflect(?:ing)?|reflections?)\b/u],
  ['comparison', /^(?:compar(?:e|ing|isons?)|(?:choose|decide) between|weigh (?:my|our|the|these) (?:options|choices)|trade[ -]?offs?)\b/u],
  ['action', /^(?:(?:next|one|simple|small|first|practical|manageable) steps?|steps? (?:can|could|should) i take)\b/u],
  ['preparation', /^(?:prepare|preparing|preparation|rehearse)\b/u],
  ['perspective', /^(?:perspective|make sense of|understand|reframe)\b/u]
];

function requestedHelpFrom(text) {
  const requested = new Set();
  for (const part of text.split(/[.!?;,\n]+|\s+(?:but|instead(?! of\b))\s+|\s+(?=(?:without|instead of)\s)/u)) {
    let clause = part.trim().replace(/\s+/gu, ' ');
    if (clause.startsWith('and ')) {
      const followup = clause.slice(4);
      // A new question or explicit instruction can follow a comma. A bare
      // list item ("don't explain, discuss, and compare") shares the veto.
      if (REQUEST_LEAD.test(followup) || NEGATIVE_LEAD.test(followup) || followup.startsWith('please ')) clause = followup;
    }
    clause = clause.replace(/^(?:(?:please|just|actually|instead(?! of\b)) )+/u, '');
    const direct = REQUEST_LEAD.test(clause) || DELIVERY_LEAD.test(clause) || /^(?:compare|reflect|prepare|reframe)\b/u.test(clause);
    const goal = clause.replace(REQUEST_LEAD, '').replace(/^please\s+/u, '');
    const declined = NEGATIVE_LEAD.test(goal);
    if (!direct && !declined) continue;
    // A rejection covers each coordinated object ("don't give advice or
    // compare them"). Only the first predicate of a positive ask is its goal.
    const objects = declined ? goal.replace(NEGATIVE_LEAD, '').split(/\s+(?:or|and)\s+/u) : [goal];
    for (const object of objects) {
      const head = object.replace(/^(?:(?:most )?need to |you to |to )/u, '').replace(DELIVERY_LEAD, '')
        .replace(/^(?:better|best|my|our|the|a|an|some|any|another)\s+/u, '');
      const kind = /^what (?:can|could|should) (?:i|we) do\b/u.test(clause) ? 'action'
        : HELP_FORMS.find(([, pattern]) => pattern.test(head))?.[0];
      if (!kind) continue;
      requested.delete(kind);
      if (!declined) requested.add(kind);
    }
  }
  return [...requested].at(-1) || null;
}

export function describeReadingQuestion(text = '') {
  if (!text.trim()) return { questionDisposition: 'absent', requestedHelp: null };
  const positive = affirmativeText(text).toLowerCase().replace(/[’‘ʼ＇]/gu, "'");
  const form = positive.replace(/\b(?:right now|(?:for |in |over )?(?:(?:this|the coming|next) (?:week|month|season)|the next (?:few )?(?:days?|weeks?))|today|tomorrow|please)\b/gu, ' ')
    .replace(/[^\p{L}\p{N}' ]/gu, ' ').replace(/\s+/gu, ' ').trim();
  // An exclusion can leave just the words that introduced it, e.g. "I am
  // not asking about career." Such wording supplies a veto without a subject.
  const open = /^(?:i(?: am|'m)?|this is|it(?: is|'s)?|my question is)?$/.test(form) || OPEN_FORMS.some(pattern => pattern.test(form));
  return { questionDisposition: open ? 'open' : 'specific', requestedHelp: requestedHelpFrom(positive) };
}
