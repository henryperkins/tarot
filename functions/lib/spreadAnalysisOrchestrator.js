import { resolveDecisionPathContext } from './decisionPathContext.js';
import { sanitizeContextSelection, sanitizeQueryCoverage } from '../../shared/readingSourceUsage.js';
/**
 * Spread Analysis Orchestration
 *
 * Coordinates the comprehensive spread analysis pipeline:
 * 1. Theme analysis (suits, elements, reversals)
 * 2. Spread-specific position analysis
 * 3. GraphRAG passage retrieval
 * 4. Ephemeris integration
 *
 * Extracted from tarot-reading.js to maintain <900 line limit.
 */

import {
  analyzeSpreadThemes,
  analyzeCelticCross,
  analyzeThreeCard,
  analyzeFiveCard,
  analyzeRelationship,
  analyzeDecision,
  analyzeSingleCard
} from './spreadAnalysis.js';
import {
  fetchEphemerisContext,
  fetchEphemerisForecast,
  matchTransitsToCards,
  getEphemerisSummary
} from './ephemerisIntegration.js';
import { getSpreadKey } from './readingQuality.js';
import { resolveSemanticScoring } from './readingTelemetry.js';
import * as graphRAG from './graphRAG.js';
import { resolveContextSelection } from './contextDetection.js';
import { withSpan } from './tracingSpans.js';

// ============================================================================
// Constants
// ============================================================================

/**
 * Default fallback themes when analysis fails or input is invalid.
 */
const FALLBACK_THEMES = {
  suitCounts: {},
  elementCounts: {},
  reversalCount: 0,
  reversalFramework: 'contextual',
  reversalDescription: {
    name: 'Context-Dependent',
    description: 'Reversed cards are interpreted individually based on context.',
    guidance: 'Read each reversal in light of its position and relationships.'
  }
};

// ============================================================================
// Forecast Timeframe Detection
// ============================================================================

const FORECAST_UNIT_DAYS = { day: 1, week: 7, month: 30, season: 90, quarter: 90 };
const FORECAST_WORD_COUNTS = { a: 1, an: 1, one: 1, two: 2, three: 3, few: 3, 'a few': 3, several: 3 };
const FORECAST_START = [
  /(?:next|coming|upcoming)(?:\s+(?<relative>\d+|one|two|three|few|several))?/u.source,
  /(?:in|within)\s+(?<duration>\d+|an?|one|two|three|a few|several)/u.source,
  /(?<current>this)/u.source
].join('|');
const FORECAST_INTERVAL = new RegExp(
  `\\b(?:(?:${FORECAST_START})\\s+(?<unit>(?:${Object.keys(FORECAST_UNIT_DAYS).join('|')})s?)\\b(?!\\s+(?:ago|of|so far|to date)\\b)|(?<ahead>week|month|season|quarter)\\s+ahead\\b(?!\\s+of\\b))`, 'gu'
);

const QUESTION_START = /^(?:(?:and|but|so|then) )?(?:how|what|which|when|where|why|who|can|could|should|will|might|would|do|does|did|is|are|am|was|were|has|have|had)\b/u;
const PARTICIPLE = /(?:\w+ed|been|done|gone|made|seen|shown|taken|felt|known|meant|written|brought|said|thought)\b/u.source;
const PAST_EVENT = new RegExp(String.raw`\b(?:did|was|were|happened|went|learnt|learned|taught|so far|to date|earlier this|looking back|(?:have|has|had)\s+(?:(?:\w+ly|already|just)\s+)*${PARTICIPLE})\b`, 'u');
const PERFECT_QUESTION = new RegExp(String.raw`^(?:what|how|where|why|which|who|when)\s+(?:has|have|had)\b.*\b${PARTICIPLE}`, 'u');
// In "what changed this week?" the question word itself is the subject.
// Requiring an object or time phrase keeps "what unexpected opportunities" prospective.
const SIMPLE_PAST_QUESTION = new RegExp(String.raw`^(?:what|who)\s+(?:${PARTICIPLE}|came|fell|took|gave|led|left|got|won|lost|found|broke|wrote|grew|became)\s+(?:this|the|during|for|from|in|into|to|at|on|out|up|apart|me|us|my|our|you|your|it|them)\b`, 'u');
const STANDALONE_PERIOD = /^(?:(?:for|during|in|over) )?(?:this (?:day|week|month|season|quarter)|(?:the )?(?:week|month|season|quarter) ahead)\??$/u;

/**
 * Detect if user question asks about a future timeframe.
 *
 * Returns the number of forecast days to fetch for an upcoming interval:
 * - Season-level: 90 days
 * - Month-level: 30 days
 * - Week-level: 14 days
 *
 * @param {string} userQuestion - User's question text
 * @returns {number|null} Number of forecast days or null
 */
export function detectForecastTimeframe(userQuestion) {
  if (typeof userQuestion !== 'string') return null;
  let horizon = 0;
  for (const [sentence] of userQuestion.toLowerCase().matchAll(/[^.!?;\n]+\??/gu)) {
    // A coach question can ask about the past and then about the week ahead.
    // Test the clause containing each interval, including text after the interval.
    const clauses = sentence.trim().split(/,\s*|\s+(?:and|but)\s+(?=(?:how|what|which|when|where|why|who)\b)/u)
      .map(clause => clause.replace(/^(?:i was|we were) (?:just )?wondering\s+/u, ''));
    const firstAsk = clauses.findIndex(clause => QUESTION_START.test(clause));
    for (const [index, clause] of clauses.entries()) {
      // A leading interval ("This week, what ...?") belongs to the question.
      // A separate statement ("I lost my job this week, what ...?") does not.
      const standalone = STANDALONE_PERIOD.test(clause);
      const request = (standalone ? clauses[index === 0 ? firstAsk : index - 1] : clause) || clause;
      const isQuestion = firstAsk < 0 ? sentence.endsWith('?') : index >= firstAsk || standalone;
      const currentOutlook = isQuestion && !PAST_EVENT.test(request) && !PERFECT_QUESTION.test(request) && !SIMPLE_PAST_QUESTION.test(request);
      for (const { groups } of clause.matchAll(FORECAST_INTERVAL)) {
        if ((groups.current || groups.ahead) && !currentOutlook) continue;
        const unit = groups.unit || groups.ahead;
        const amount = groups.relative || groups.duration;
        const singular = unit.replace(/s$/u, '');
        const impliedCount = singular === unit ? 1 : 3;
        const count = amount ? FORECAST_WORD_COUNTS[amount] ?? Number(amount) : impliedCount;
        const days = count * FORECAST_UNIT_DAYS[singular];
        if (days) horizon = Math.max(horizon, days <= 14 ? 14 : days <= 30 ? 30 : 90);
      }
    }
  }
  return horizon || null;
}

// ============================================================================
// Ephemeris Client Payload
// ============================================================================

/**
 * Build a minimal, UI-friendly ephemeris payload.
 *
 * We intentionally do NOT ship full planet/aspect arrays to keep payload size small.
 *
 * @param {Object} ephemerisContext - Full ephemeris context from API
 * @returns {Object} Minimal client payload
 */
export function buildEphemerisClientPayload(ephemerisContext) {
  if (!ephemerisContext?.available) {
    return {
      available: false,
      error: ephemerisContext?.error || null,
      locationUsed: false
    };
  }

  const moon = ephemerisContext.moonPhase || null;
  const locationContext = ephemerisContext.locationContext || {};

  return {
    available: true,
    timestamp: ephemerisContext.timestamp || null,
    source: ephemerisContext.source || null,
    summary: getEphemerisSummary(ephemerisContext),
    moonPhase: moon ? {
      phaseName: moon.phaseName || null,
      illumination: typeof moon.illumination === 'number' ? moon.illumination : null,
      sign: moon.sign || null,
      isWaxing: typeof moon.isWaxing === 'boolean' ? moon.isWaxing : null,
      interpretation: moon.interpretation || null,
      exactLunation: moon.exactLunation ? {
        type: moon.exactLunation.type,
        sign: moon.exactLunation.sign,
        date: moon.exactLunation.date
      } : null
    } : null,
    locationUsed: Boolean(locationContext.locationUsed),
    timezone: locationContext.timezone || 'UTC'
  };
}

/**
 * Build the client-facing spreadAnalysis payload.
 *
 * Standardizes the spread analysis structure with version info.
 * Used in response payloads for readings and streaming metadata.
 *
 * @param {Object} analysis - Analysis result from performSpreadAnalysis
 * @returns {Object} Client-facing spread analysis payload
 */
export function buildSpreadAnalysisPayload(analysis) {
  return {
    version: '1.0.0',
    spreadKey: analysis?.spreadKey || 'general',
    ...(analysis?.spreadAnalysis || {})
  };
}

// ============================================================================
// GraphRAG Placeholder Builder
// ============================================================================

// Source-usage reason reported for each placeholder reason.
const PLACEHOLDER_SKIPPED_REASONS = {
  'graphrag-disabled-env': 'disabled_by_env',
  'missing-graph-keys': 'no_patterns_detected',
  'retrieval-error': 'retrieval_error'
};

/**
 * Build a placeholder GraphRAG payload when retrieval is disabled or fails.
 *
 * @param {Object} graphKeys - Graph pattern keys from theme analysis
 * @param {boolean} requestedSemanticScoring - Whether semantic scoring was requested
 * @param {boolean} enableSemanticScoring - Whether semantic scoring is available
 * @param {string} reason - 'graphrag-disabled-env', 'missing-graph-keys' (no patterns
 *   detected) or 'retrieval-error' (pattern detection or its passage preview failed)
 * @returns {Object} Placeholder GraphRAG payload
 */
function buildGraphRAGPlaceholder(graphKeys, requestedSemanticScoring, enableSemanticScoring, reason) {
  const { patternsDetected } = graphRAG.buildRetrievalSummary(graphKeys, []);
  // Requested semantic scoring never ran because retrieval itself was skipped
  const semanticScoringFallbackReason = !requestedSemanticScoring
    ? null
    : reason === 'graphrag-disabled-env'
      ? 'graphrag-disabled'
      : reason === 'missing-graph-keys'
        ? 'no-graph-patterns'
        : 'retrieval-skipped';

  const qualityMetrics = {
    averageRelevance: 0,
    minRelevance: 0,
    maxRelevance: 0,
    belowRelevanceThresholdPassages: 0,
    semanticScoringUsed: false,
    semanticScoringAttempted: false
  };

  return {
    passages: [],
    formattedBlock: null,
    retrievalSummary: {
      retrievalMode: reason === 'graphrag-disabled-env' ? 'disabled' : null,
      graphKeysProvided: Boolean(graphKeys),
      patternsDetected,
      passagesRetrieved: 0,
      passagesByType: {},
      passagesByPriority: {},
      semanticScoringRequested: requestedSemanticScoring,
      semanticScoringUsed: false,
      semanticScoringFallback: requestedSemanticScoring,
      semanticScoringFallbackReason,
      semanticScoringAttempted: false,
      qualityMetrics,
      reason,
      skippedReason: PLACEHOLDER_SKIPPED_REASONS[reason] || 'retrieval_failed_or_empty'
    },
    maxPassages: 0,
    initialPassageCount: 0,
    rankingStrategy: null,
    enableSemanticScoring,
    qualityMetrics,
    semanticScoringRequested: requestedSemanticScoring,
    semanticScoringUsed: false,
    semanticScoringFallback: requestedSemanticScoring,
    semanticScoringAttempted: false
  };
}

// ============================================================================
// Main Orchestration Function
// ============================================================================

/**
 * Perform comprehensive spread analysis.
 *
 * Returns themes, spread-specific relationships, GraphRAG passages,
 * and ephemeris context for use in narrative generation.
 *
 * @param {Object} spreadInfo - Spread metadata
 * @param {Array} cardsInfo - Array of drawn cards
 * @param {Object} options - Analysis options
 * @param {string} options.reversalFrameworkOverride - Force specific reversal framework
 * @param {string} options.deckStyle - Deck style for card interpretation
 * @param {string} options.userQuestion - User's question text
 * @param {string} options.contextInputText - Sanitized combined context text (question + reflections + focus areas)
 * @param {Object} options.contextSources - Separate current question/reflections and saved focus for topic precedence
 * @param {string} options.subscriptionTier - User's subscription tier
 * @param {Object} options.location - User's location for ephemeris
 * @param {string} [options.referenceTime] - ISO instant for transits and forecast (defaults to now;
 *   pass a past reading's timestamp to reproduce its astrological context)
 * @param {boolean} options.enableSemanticScoring - Enable semantic GraphRAG scoring
 * @param {string} requestId - Request ID for logging
 * @param {Object} env - Cloudflare environment bindings
 * @returns {Promise<Object>} Analysis result with themes, spreadAnalysis, graphRAGPayload, ephemeris
 */
export async function performSpreadAnalysis(spreadInfo, cardsInfo, options = {}, requestId = 'unknown', env = null) {
  return withSpan('tarot.spreadAnalysis', {
    'tarot.request_id': requestId,
    'tarot.spread': spreadInfo?.name || 'unknown',
    'tarot.card_count': cardsInfo?.length || 0,
    'tarot.deck_style': options?.deckStyle || 'rws-1909',
  }, (span) => (
    performSpreadAnalysisInner(spreadInfo, cardsInfo, options, requestId, env, span)
  ));
}

async function performSpreadAnalysisInner(
  spreadInfo,
  cardsInfo,
  options = {},
  requestId = 'unknown',
  env = null,
  span
) {
  // Guard against malformed input (defensive: validatePayload should have run already)
  if (!spreadInfo || !Array.isArray(cardsInfo) || cardsInfo.length === 0) {
    console.warn(`[${requestId}] performSpreadAnalysis: missing or invalid spreadInfo/cardsInfo, falling back to generic themes only.`);
    return {
      themes: { ...FALLBACK_THEMES },
      spreadAnalysis: null,
      spreadKey: 'general'
    };
  }

  // Pass env through to options for API access in semantic scoring
  if (env && !options.env) {
    options.env = env;
  }

  // Apply semantic scoring config from environment if not already specified.
  // Preserve `undefined` so downstream GraphRAG auto-detection can kick in.
  if (options.enableSemanticScoring === undefined) {
    const resolvedSemanticScoring = resolveSemanticScoring(env, undefined);
    if (resolvedSemanticScoring !== undefined) {
      options.enableSemanticScoring = resolvedSemanticScoring;
    }
  }
  if (options.enableSemanticScoring === null) {
    options.enableSemanticScoring = undefined;
  }

  const contextSpreadKey = getSpreadKey(spreadInfo?.name, spreadInfo?.key || 'custom');
    const contextInputText =
      typeof options.contextInputText === 'string' && options.contextInputText.trim()
        ? options.contextInputText
        : (options.userQuestion || '');
    const hasLegacyDecisionPaths = !options.contextSelection && contextSpreadKey === 'decision'
      && resolveDecisionPathContext({ spreadKey: contextSpreadKey, cardsInfo, decisionPaths: options.decisionPaths }).sources.length > 0;
    const selection = options.contextSelection || resolveContextSelection({
      ...(hasLegacyDecisionPaths ? { cardsInfo } : {}),
      ...(options.contextSources || {
        userQuestion: options.userQuestion,
        ...(hasLegacyDecisionPaths || options.reflectionsText !== undefined || cardsInfo.some((card) => card?.userReflection) ? { cardsInfo } : {}),
        reflectionsText: options.reflectionsText,
        decisionPaths: options.decisionPaths,
        focusAreas: options.focusAreas,
        contextInputText
      })
    }, contextSpreadKey);
  // =========================================================================
  // Step 1: Theme Analysis (suits, elements, majors, reversals)
  // =========================================================================
  let themes;
  // A failed analysis leaves no graph keys; report that as an error, not as "no patterns".
  let graphContextFailed = false;
  try {
    console.log(`[${requestId}] Analyzing spread themes...`);
    themes = await analyzeSpreadThemes(cardsInfo, {
      reversalFrameworkOverride: options.reversalFrameworkOverride,
      deckStyle: options.deckStyle,
      userQuestion: options.userQuestion,
      contextSelection: selection,
      env: options.env,
      onKnowledgeGraphError: () => { graphContextFailed = true; }
    });
    console.log(`[${requestId}] Theme analysis complete:`, {
      suitCounts: themes.suitCounts,
      elementCounts: themes.elementCounts,
      reversalCount: themes.reversalCount,
      framework: themes.reversalFramework
    });

    // Enable symbol annotations for premium tiers (plus/pro)
    // Adds archetype and key visual symbols to position text
    const tier = options.subscriptionTier || 'free';
    if (tier === 'plus' || tier === 'pro') {
      themes.includeSymbols = true;
    }
  } catch (err) {
    console.error(`[${requestId}] performSpreadAnalysis: analyzeSpreadThemes failed, using minimal fallback themes.`, err);
    themes = { ...FALLBACK_THEMES };
    graphContextFailed = true;
  }

  // =========================================================================
  // Step 2: Spread-Specific Position Analysis
  // =========================================================================
  let spreadAnalysis = null;
  let spreadKey = 'general';
  let graphRAGPayload = null;

  try {
    spreadKey = getSpreadKey(spreadInfo.name, spreadInfo?.key || 'custom');
    console.log(`[${requestId}] Spread key identified: ${spreadKey}`);

    if (spreadKey === 'celtic' && cardsInfo.length === 10) {
      console.log(`[${requestId}] Performing Celtic Cross analysis...`);
      spreadAnalysis = analyzeCelticCross(cardsInfo);
      console.log(`[${requestId}] Celtic Cross analysis complete`);
    } else if (spreadKey === 'threeCard' && cardsInfo.length === 3) {
      console.log(`[${requestId}] Performing Three-Card analysis...`);
      spreadAnalysis = analyzeThreeCard(cardsInfo);
      console.log(`[${requestId}] Three-Card analysis complete`);
    } else if (spreadKey === 'fiveCard' && cardsInfo.length === 5) {
      console.log(`[${requestId}] Performing Five-Card analysis...`);
      spreadAnalysis = analyzeFiveCard(cardsInfo);
      console.log(`[${requestId}] Five-Card analysis complete`);
    } else if (spreadKey === 'relationship' && cardsInfo.length >= 3) {
      console.log(`[${requestId}] Performing Relationship analysis...`);
      spreadAnalysis = analyzeRelationship(cardsInfo);
      console.log(`[${requestId}] Relationship analysis complete`);
    } else if (spreadKey === 'decision' && cardsInfo.length === 5) {
      console.log(`[${requestId}] Performing Decision analysis...`);
      spreadAnalysis = analyzeDecision(cardsInfo);
      console.log(`[${requestId}] Decision analysis complete`);
    } else if (spreadKey === 'single' && cardsInfo.length === 1) {
      console.log(`[${requestId}] Performing Single-Card analysis...`);
      spreadAnalysis = analyzeSingleCard(cardsInfo);
      console.log(`[${requestId}] Single-Card analysis complete`);
    } else {
      console.log(`[${requestId}] No specific analysis for spreadKey: ${spreadKey} with ${cardsInfo.length} cards`);
    }
  } catch (err) {
    console.error(`[${requestId}] performSpreadAnalysis: spread-specific analysis failed, continuing with themes only.`, err);
    spreadAnalysis = null;
    spreadKey = 'general';
  }

  // =========================================================================
  // Step 3: GraphRAG Passage Retrieval
  // =========================================================================
  try {
    const graphKeys = themes?.knowledgeGraph?.graphKeys;
    // Every nonempty spread has graph keys; retrieve only when they hold a pattern.
    if (graphRAG.hasMeaningfulGraphKeys(graphKeys)) {
      const questionContext = selection.graphRAGContext;
      const graphQuery = selection.retrievalQuery;
      const semanticAvailable = graphRAG.isSemanticScoringAvailable(options.env);
      const semanticScoringSetting = options.enableSemanticScoring;
      const isAutoSemanticScoring = semanticScoringSetting === undefined || semanticScoringSetting === null;
      const requestedSemanticScoring =
        semanticScoringSetting === true ||
        (isAutoSemanticScoring && semanticAvailable);
      const enableSemanticScoring = requestedSemanticScoring && semanticAvailable;

      const retrievalMode = graphRAG.resolveRetrievalMode({ graphEnabled: graphRAG.isGraphRAGEnabled(options.env), qualityFilteringDisabled: options.env?.DISABLE_QUALITY_FILTERING === true || options.env?.DISABLE_QUALITY_FILTERING === 'true', semanticRequested: requestedSemanticScoring, keywordQuery: selection.retrievalContentText });

      if (retrievalMode === 'semantic' && !semanticAvailable) {
        console.warn(
          `[${requestId}] Semantic scoring requested but embeddings are unavailable (no Workers AI binding); falling back to keyword scoring.`
        );
      }

      if (retrievalMode === 'disabled') {
        graphRAGPayload = buildGraphRAGPlaceholder(graphKeys, requestedSemanticScoring, enableSemanticScoring, 'graphrag-disabled-env');
        Object.assign(graphRAGPayload.retrievalSummary, { retrievalMode: 'disabled', contextSelection: sanitizeContextSelection(selection), queryCoverage: sanitizeQueryCoverage(selection.queryCoverage), questionContext, contextSource: selection.source, contextClarifiedBy: selection.clarifiedBy });
        themes.knowledgeGraph = themes.knowledgeGraph || { graphKeys: graphKeys || null };
        themes.knowledgeGraph.graphRAGPayload = graphRAGPayload;
      } else {
        // Pass subscription tier for tier-aware passage limits
        const tier = options.subscriptionTier || 'free';
        const maxPassages = graphRAG.getPassageCountForSpread(spreadKey || 'general', tier);
        console.log(`[${requestId}] GraphRAG passage limit: ${maxPassages} (tier: ${tier})`);

        const passages = await graphRAG.retrievePassagesWithQuality(graphKeys, {
          maxPassages,
          deckStyle: options.deckStyle || 'rws-1909',
          userQuery: graphQuery,
          keywordQuery: selection.retrievalContentText,
          questionContext,
          sensitiveContext: selection.sensitiveContext,
          narrativeHighlights: themes.knowledgeGraph.narrativeHighlights,
          minRelevanceScore: 0.3,
          enableDeduplication: true,
          enableSemanticScoring: requestedSemanticScoring,
          signal: options.signal,
          env: options.env
        });
        let retrievalSummary = graphRAG.buildQualityRetrievalSummary(graphKeys, passages);

        const semanticScoringUsed = retrievalSummary?.qualityMetrics?.semanticScoringUsed === true;
        const semanticScoringFallback = requestedSemanticScoring && !semanticScoringUsed;
        const semanticScoringFallbackReason = retrievalSummary.semanticScoringFallbackReason || (!semanticScoringFallback
          ? null
          : !semanticAvailable
            ? 'embeddings-not-configured'
            : passages.length === 0
              ? 'no-passages'
              : passages.some((p) => p?._qualityFilteringDisabled)
                ? 'quality-filtering-disabled'
                : !retrievalSummary?.qualityMetrics?.semanticScoringAttempted
                  ? 'no-query'
                  : 'embeddings-failed');

        retrievalSummary = {
          ...retrievalSummary,
          questionContext,
          contextSource: selection.source,
          contextClarifiedBy: selection.clarifiedBy,
          contextSelection: sanitizeContextSelection(selection),
          queryCoverage: sanitizeQueryCoverage(selection.queryCoverage),
          semanticScoringRequested: requestedSemanticScoring,
          semanticScoringUsed,
          semanticScoringFallback,
          semanticScoringFallbackReason
        };

        const formattedBlock = graphRAG.formatPassagesForPrompt(passages, {
          deckStyle: options.deckStyle || 'rws-1909',
          sensitiveContext: selection.sensitiveContext,
          includeSource: true,
          markdown: true
        });

        graphRAGPayload = {
          passages,
          formattedBlock,
          retrievalSummary,
          maxPassages,
          initialPassageCount: passages.length,
          // What actually scored the passages, not what was configured
          rankingStrategy: graphRAG.describeScoringMethod(passages),
          enableSemanticScoring,
          qualityMetrics: retrievalSummary.qualityMetrics || null,
          semanticScoringRequested: requestedSemanticScoring,
          semanticScoringUsed,
          semanticScoringFallback
        };

        // Make memoized payload discoverable to downstream consumers
        themes.knowledgeGraph = {
          ...(themes.knowledgeGraph || {}),
          graphRAGPayload
        };
      }
    } else {
      // GraphRAG is disabled, no patterns were detected, or analysis failed; attach placeholder telemetry
      const requestedSemanticScoring = options.enableSemanticScoring === true;
      const reason = !graphRAG.isGraphRAGEnabled(options.env)
        ? 'graphrag-disabled-env'
        : graphContextFailed ? 'retrieval-error' : 'missing-graph-keys';
      graphRAGPayload = buildGraphRAGPlaceholder(
        null,
        requestedSemanticScoring,
        Boolean(options.enableSemanticScoring),
        reason
      );
      themes.knowledgeGraph = themes.knowledgeGraph || { graphKeys: null };
      themes.knowledgeGraph.graphRAGPayload = graphRAGPayload;
      console.warn(`[${requestId}] GraphRAG skipped: ${reason === 'missing-graph-keys' ? 'no graph patterns detected for this spread' : reason}.`);
    }
    if (graphRAGPayload?.retrievalSummary) Object.assign(graphRAGPayload.retrievalSummary, { contextSelection: sanitizeContextSelection(selection), queryCoverage: sanitizeQueryCoverage(selection.queryCoverage), questionContext: selection.graphRAGContext, contextSource: selection.source, contextClarifiedBy: selection.clarifiedBy });
  } catch (err) {
    console.warn(`[${requestId}] performSpreadAnalysis: GraphRAG memoization failed: ${err.message}`);
  }

  // =========================================================================
  // Step 4: Ephemeris Integration
  // =========================================================================
  let ephemerisContext = null;
  let transitResonances = [];
  let ephemerisForecast = null;

  try {
    console.log(`[${requestId}] Fetching ephemeris context...`);
    const referenceTime = options.referenceTime || new Date().toISOString();
    ephemerisContext = await fetchEphemerisContext(referenceTime, { location: options.location });

    if (ephemerisContext?.available) {
      console.log(`[${requestId}] Ephemeris context available:`, getEphemerisSummary(ephemerisContext));

      // Match current transits to drawn cards
      transitResonances = matchTransitsToCards(cardsInfo, ephemerisContext);
      if (transitResonances.length > 0) {
        console.log(`[${requestId}] Found ${transitResonances.length} transit resonance(s)`);
      }

      // Check if question asks about future timeframe
      const forecastDays = detectForecastTimeframe(options.userQuestion);
      if (forecastDays) {
        console.log(`[${requestId}] Detected future timeframe, fetching ${forecastDays}-day forecast...`);
        ephemerisForecast = await fetchEphemerisForecast(forecastDays, {
          referenceTime,
          timezone: options.location?.timezone
        });
        if (ephemerisForecast?.available) {
          console.log(`[${requestId}] Forecast available: ${ephemerisForecast.events?.length || 0} events`);
        }
      }
    } else {
      console.log(`[${requestId}] Ephemeris context not available (server may not be running)`);
    }
  } catch (err) {
    console.warn(`[${requestId}] performSpreadAnalysis: Ephemeris fetch failed: ${err.message}`);
    ephemerisContext = { available: false, error: err.message };
  }

  if (span && spreadKey) {
    span.setAttribute('tarot.spread_key', spreadKey);
  }

  return {
    themes,
    spreadAnalysis,
    spreadKey,
    graphRAGPayload,
    ephemerisContext,
    ephemerisForecast,
    transitResonances
  };
}
