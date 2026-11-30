import { prepareReadingContextSources } from './readingContextSources.js';
import { buildReadingRetrievalQuery } from './readingRetrievalQuery.js';
import { CONTEXT_KEYWORDS, GRAPH_RAG_CONTEXT_KEYWORDS, GRAPH_RAG_CONTEXT_PRIORITY, countMatches, positiveContextPhrases, contextPhraseMatches } from './readingContextVocabulary.js';
import { describeReadingQuestion, questionTextForTopicScoring } from './readingQuestionContext.js';
import { resolveReadingSensitiveContext } from './readingSensitiveContext.js';
import { normalizeContext } from './narrative/helpers.js';
import { sanitizeText } from './utils.js';
import {
  USER_QUESTION_MAX_LENGTH,
  REFLECTIONS_TEXT_MAX_LENGTH
} from '../../shared/contracts/readingSchema.js';

const SPREAD_CONTEXT_DEFAULTS = {
  relationship: 'love',
  decision: 'decision'
};

const GRAPH_RAG_SPREAD_DEFAULTS = {
  relationship: 'relationship'
};

// The accepted question (2,000) and reflections (5,000), existing six bounded
// focus labels, and section labels all fit within the embedding input boundary.
// Smaller explicit caller budgets remain supported without shortening defaults.
const MAX_CONTEXT_TEXT_LENGTH = 8000;

function sanitizeQuestion(question) {
  return typeof question === 'string' ? question.trim().toLowerCase() : '';
}

function sanitizeContextSegment(value, maxLength) {
  if (typeof value !== 'string') return '';
  return sanitizeText(value, {
    maxLength,
    addEllipsis: true,
    stripMarkdown: true,
    stripControlChars: true,
    collapseWhitespace: true,
    filterInstructions: true
  });
}

function normalizeFocusAreas(focusAreas) {
  if (!Array.isArray(focusAreas)) return [];

  return focusAreas
    .map((entry) => {
      if (typeof entry === 'string') return entry;
      if (entry && typeof entry === 'object') {
        if (typeof entry.label === 'string') return entry.label;
        if (typeof entry.name === 'string') return entry.name;
      }
      return '';
    })
    .map((value) => sanitizeContextSegment(value, 60))
    .filter(Boolean)
    .slice(0, 6);
}

export function buildContextInferenceInput({
  userQuestion,
  reflectionsText,
  focusAreas,
  maxLength = MAX_CONTEXT_TEXT_LENGTH
} = {}) {
  const segments = [];
  const safeQuestion = sanitizeContextSegment(userQuestion, USER_QUESTION_MAX_LENGTH);
  const safeReflections = sanitizeContextSegment(reflectionsText, REFLECTIONS_TEXT_MAX_LENGTH);
  const normalizedFocusAreas = normalizeFocusAreas(focusAreas);

  if (safeQuestion) {
    segments.push(`question: ${safeQuestion}`);
  }
  if (safeReflections) {
    segments.push(`reflections: ${safeReflections}`);
  }
  if (normalizedFocusAreas.length > 0) {
    segments.push(`focus areas: ${normalizedFocusAreas.join(', ')}`);
  }

  if (segments.length === 0) {
    return '';
  }

  const safeMaxLength = Number.isFinite(maxLength) && maxLength > 0
    ? Math.min(Math.floor(maxLength), MAX_CONTEXT_TEXT_LENGTH)
    : MAX_CONTEXT_TEXT_LENGTH;

  return sanitizeText(segments.join(' | '), {
    maxLength: safeMaxLength,
    addEllipsis: true,
    stripMarkdown: true,
    stripControlChars: true,
    collapseWhitespace: true,
    filterInstructions: true
  });
}

/**
 * Select topic evidence before applying spread defaults. Sources remain separate
 * so a long reflection or saved preference cannot outvote a clear question.
 * The original fields are still supplied independently to the narrative prompt.
 */
function leadingContexts(scores) {
  const highest = Math.max(0, ...Object.values(scores));
  return highest > 0 ? Object.keys(scores).filter((key) => scores[key] === highest) : [];
}

/**
 * Resolve a private version-1 server decision from complete separate sources.
 * retrievalContentText is the content-only lexical companion to retrievalQuery.
 * Legacy contextInputText is lower-fidelity compatibility data, considered only
 * when structured background fields are absent. Never accept this result on wire.
 * @returns {{version: 1, context: string, graphRAGContext: string, source: string,
 * questionDisposition: string, requestedHelp: string|null,
 * clarifiedBy: string|null, selectedSourceIds: string[], retrievalQuery: string,
 * retrievalContentText: string, queryCoverage: Object[], excludedContexts: Object}}
 */
export function resolveContextSelection(input = {}, spreadKey, options = {}) {
  const hasStructured = Array.isArray(input.sources) || typeof input.reflectionsText === 'string'
    || Array.isArray(input.focusAreas) || Array.isArray(input.cardsInfo) || input.decisionPaths;
  const sources = Array.isArray(input.sources) ? input.sources : prepareReadingContextSources({
    ...input,
    spreadKey,
    reflectionsText: !hasStructured && input.contextInputText !== input.userQuestion
      ? input.contextInputText : input.reflectionsText
  });
  const excludedContexts = Object.fromEntries([['reading', CONTEXT_KEYWORDS], ['graph', GRAPH_RAG_CONTEXT_KEYWORDS]].map(([taxonomy, vocabulary]) => [taxonomy,
    Object.entries(vocabulary).filter(([, keywords]) => {
      const matches = sources.filter(entry => entry.kind === 'question')
        .flatMap(entry => contextPhraseMatches(entry.text, keywords, { includeExcluded: true }));
      return matches.some(match => match.excluded && match.exclusionScope === 'topic')
        && !matches.some(match => !match.excluded);
    }).map(([key]) => key)
  ]));
  const group = (source, entries) => ({
    source, entries,
    reading: scores(entries, CONTEXT_KEYWORDS, excludedContexts.reading),
    graph: scores(entries, GRAPH_RAG_CONTEXT_KEYWORDS, excludedContexts.graph)
  });
  // Count distinct phrases across the complete sources, never repeated copies.
  function scores(entries, vocabulary, excluded) {
    return Object.fromEntries(Object.entries(vocabulary).map(([key, keywords]) => {
      const phrases = new Set(entries.flatMap((entry) => positiveContextPhrases(entry.kind === 'question' ? questionTextForTopicScoring(entry.text) : entry.text, keywords)));
      return [key, excluded.includes(key) ? 0 : [...phrases].reduce((sum, phrase) => sum + (phrase.includes(' ') ? 3 : 2), 0)];
    }));
  }
  const question = group('question', sources.filter((entry) => entry.kind === 'question'));
  const questionText = question.entries.map(entry => entry.text).join(' ');
  const { questionDisposition, requestedHelp } = describeReadingQuestion(questionText);
  // "Should I" is common to every topic. An explicit choice can supply a
  // lens of its own when there is no concrete subject such as a job offer.
  const hasQuestionTopic = Object.entries(question.reading).some(([key, score]) => key !== 'decision' && score > 0)
    || Object.values(question.graph).some(score => score > 0);
  const choiceOnly = !hasQuestionTopic && !excludedContexts.reading.includes('decision')
    && (requestedHelp === 'comparison' || positiveContextPhrases(questionText, [
      'decision', 'deciding', 'dilemma', 'crossroads'
    ]).length > 0);
  question.reading.decision = choiceOnly ? 1 : 0;
  const notes = group('reflections', sources.filter((entry) => ['reflection', 'cardReflection'].includes(entry.kind)));
  const paths = group('decisionPaths', sources.filter((entry) => entry.kind === 'decisionPath'));
  const focus = group('focusAreas', sources.filter((entry) => entry.kind === 'savedFocus'));
  const hasEvidence = (entry) => [...Object.values(entry.reading), ...Object.values(entry.graph)].some((score) => score > 0);
  const normalizedSpread = typeof spreadKey === 'string' ? spreadKey.toLowerCase() : '';
  const readingDefault = SPREAD_CONTEXT_DEFAULTS[normalizedSpread];
  const graphDefault = GRAPH_RAG_SPREAD_DEFAULTS[normalizedSpread];
  const allowedReadingDefault = excludedContexts.reading.includes(readingDefault) ? null : readingDefault;
  const allowedGraphDefault = excludedContexts.graph.includes(graphDefault) ? null : graphDefault;
  const spreadDefault = allowedReadingDefault || allowedGraphDefault;
  const selected = (questionDisposition === 'specific' ? question : null)
    || [notes, paths, focus].find(hasEvidence)
    || (choiceOnly && !spreadDefault ? question : null);
  let clarifiedBy = null;
  const contributors = new Set();
  const pick = (taxonomy, priority) => {
    let candidates = leadingContexts(selected[taxonomy]);
    if (selected === question && candidates.length > 1) {
      for (const background of [notes, paths]) {
        const narrowed = leadingContexts(Object.fromEntries(candidates.map((key) => [key, background[taxonomy][key]])));
        if (narrowed.length && narrowed.length < candidates.length) {
          candidates = narrowed;
          clarifiedBy = background.source;
          const vocabulary = taxonomy === 'reading' ? CONTEXT_KEYWORDS : GRAPH_RAG_CONTEXT_KEYWORDS;
          const decidingWords = narrowed.flatMap(key => vocabulary[key]);
          for (const entry of background.entries) {
            if (positiveContextPhrases(entry.text, decidingWords).length) contributors.add(entry);
          }
        }
      }
    }
    return priority.find((key) => candidates.includes(key)) || candidates[0] || 'general';
  };
  const result = {
    version: 1,
    questionDisposition,
    requestedHelp,
    excludedContexts,
    context: normalizeContext(selected
      ? pick('reading', ['decision', 'wellbeing', 'love', 'career', 'self', 'spiritual'])
      : allowedReadingDefault || 'general', options),
    graphRAGContext: selected ? pick('graph', GRAPH_RAG_CONTEXT_PRIORITY) : allowedGraphDefault || 'general',
    source: selected?.source || (spreadDefault ? 'spread' : 'none'),
    clarifiedBy,
    selectedSourceIds: []
  };
  result.selectedSourceIds = [...new Set([...(selected?.entries || []), ...contributors])].filter((entry) => (selected === question && entry.kind === 'question') || positiveContextPhrases(entry.text,
    [...(CONTEXT_KEYWORDS[result.context] || []), ...(GRAPH_RAG_CONTEXT_KEYWORDS[result.graphRAGContext] || [])]).length > 0).map((entry) => entry.id);
  // Legacy aggregates can contain saved focus labels under a reflection ID.
  // Only separately supplied reader fields can establish sensitive eligibility.
  const sensitiveContext = resolveReadingSensitiveContext({ sources: hasStructured ? sources : question.entries, contextSelection: result });
  const query = buildReadingRetrievalQuery(sources, result, options);
  return { ...result, sensitiveContext, retrievalQuery: query.text, retrievalContentText: query.contentText, queryCoverage: query.coverage };
}

export function inferContext(userQuestion, spreadKey, options = {}) {
  const { onUnknown } = options;
  const normalizedSpreadKey = typeof spreadKey === 'string' ? spreadKey.toLowerCase() : '';
  const defaultContext = SPREAD_CONTEXT_DEFAULTS[normalizedSpreadKey] || null;

  const text = sanitizeQuestion(userQuestion);
  const scores = {
    love: 0,
    career: 0,
    self: 0,
    spiritual: 0,
    wellbeing: 0,
    decision: 0
  };

  for (const [context, keywords] of Object.entries(CONTEXT_KEYWORDS)) {
    scores[context] = countMatches(text, keywords);
  }

  // Weight spread default slightly to break ties when relevant
  if (defaultContext) {
    scores[defaultContext] += 1;
  }

  let bestContext = 'general';
  let bestScore = 0;

  for (const [context, score] of Object.entries(scores)) {
    if (score > bestScore) {
      bestScore = score;
      bestContext = context;
    } else if (score === bestScore && score > 0) {
      // Tie-breaker priority: decision > wellbeing > love > career > self > spiritual
      // decision/wellbeing first since they're more specific intents
      const priority = ['decision', 'wellbeing', 'love', 'career', 'self', 'spiritual'];
      if (priority.indexOf(context) < priority.indexOf(bestContext)) {
        bestContext = context;
      }
    }
  }

  if (bestScore === 0 && defaultContext) {
    return normalizeContext(defaultContext, { onUnknown });
  }

  const detected = bestScore > 0 ? bestContext : 'general';
  return normalizeContext(detected, { onUnknown });
}

export function inferGraphRAGContext(userQuestion, spreadKey) {
  const normalizedSpreadKey = typeof spreadKey === 'string' ? spreadKey.toLowerCase() : '';
  const defaultContext = GRAPH_RAG_SPREAD_DEFAULTS[normalizedSpreadKey] || null;
  const text = sanitizeQuestion(userQuestion);

  const scores = {};
  for (const [context, keywords] of Object.entries(GRAPH_RAG_CONTEXT_KEYWORDS)) {
    scores[context] = countMatches(text, keywords);
  }

  if (defaultContext && scores[defaultContext] !== undefined) {
    scores[defaultContext] += 1;
  }

  let bestContext = 'general';
  let bestScore = 0;

  for (const [context, score] of Object.entries(scores)) {
    if (score > bestScore) {
      bestScore = score;
      bestContext = context;
    } else if (score === bestScore && score > 0) {
      const currentPriority = GRAPH_RAG_CONTEXT_PRIORITY.indexOf(context);
      const bestPriority = GRAPH_RAG_CONTEXT_PRIORITY.indexOf(bestContext);
      if (currentPriority !== -1 && (bestPriority === -1 || currentPriority < bestPriority)) {
        bestContext = context;
      }
    }
  }

  if (bestScore === 0 && defaultContext) {
    return defaultContext;
  }

  return bestScore > 0 ? bestContext : 'general';
}


/** Prompt interests can supplement the frozen lens, without entering current-led retrieval. */
export function selectPromptFocusAreas(focusAreas, contextSelection) {
  if (!Array.isArray(focusAreas) || !contextSelection) return [];
  const selectedKeywords = [
    ...(CONTEXT_KEYWORDS[contextSelection.context] || []),
    ...(GRAPH_RAG_CONTEXT_KEYWORDS[contextSelection.graphRAGContext] || [])
  ];
  const excludedKeywords = [
    ...(contextSelection.excludedContexts?.reading || []).flatMap(key => CONTEXT_KEYWORDS[key] || []),
    ...(contextSelection.excludedContexts?.graph || []).flatMap(key => GRAPH_RAG_CONTEXT_KEYWORDS[key] || [])
  ];
  return [...new Set(focusAreas.slice(0, 12).map(value => typeof value === 'string'
    ? sanitizeContextSegment(value, 40) : '').filter(Boolean))]
    .filter(label => positiveContextPhrases(label, selectedKeywords).length > 0
      && positiveContextPhrases(label, excludedKeywords).length === 0).slice(0, 5);
}
