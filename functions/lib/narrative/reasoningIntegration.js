/**
 * Reasoning Chain Integration Layer
 *
 * Connects the reasoning chain to existing narrative builders,
 * providing reasoning-informed template selection and synthesis building.
 *
 * @module reasoningIntegration
 */

import {
  buildReadingReasoning
} from './reasoning.js';

import { sanitizeDisplayName } from './styleHelpers.js';
import { pickOne, isProseMode, sanitizeQuestionForNarrative } from './helpers.js';
import { getSpreadKey } from '../readingQuality.js';

// ============================================================================
// REASONING-INFORMED TEMPLATE SELECTION
// ============================================================================

/**
 * Connector phrases based on reasoning context
 */
const REASONING_CONNECTORS = {
  // Tension-aware connectors
  'emotional-contrast-ascending': [
    'Yet from this weight, something begins to lift—',
    'But here, the energy shifts toward—',
    'And yet, light breaks through as—'
  ],
  'emotional-contrast-descending': [
    'However, this brightness meets shadow with—',
    'Yet this gives way to—',
    'But now, a different energy emerges—'
  ],
  'elemental-opposition': [
    'This elemental tension asks for integration—',
    'These opposing forces meet in—',
    'Balancing this friction, we find—'
  ],
  'action-reflection-to-reflection': [
    'Yet before moving further, consider—',
    'But first, pause to receive—',
    'However, stillness precedes action—'
  ],
  'action-reflection-to-action': [
    'And yet, action calls through—',
    'But now movement beckons with—',
    'However, the time for doing arrives—'
  ],

  // Arc-aware connectors
  'arc-struggle-to-resolution': [
    'From this difficulty, transformation unfolds—',
    'Through this challenge, growth emerges—',
    'This struggle seeds what follows—'
  ],
  'arc-inner-journey': [
    'Going deeper within—',
    'Turning inward further—',
    'In the quiet space—'
  ],
  'arc-active-momentum': [
    'Building on this energy—',
    'With momentum gathering—',
    'Moving forward decisively—'
  ],

  // Emphasis-aware connectors
  'pivot-incoming': [
    'This brings us to the pivot—',
    'And here, at the turning point—',
    'Now, at the heart of it—'
  ],
  'after-pivot': [
    'From this pivot, we see—',
    'With this as the fulcrum—',
    'Building on this insight—'
  ]
};

/**
 * Select a connector phrase based on reasoning context
 *
 * @param {Object} reasoning - The reasoning chain
 * @param {number} currentIndex - Current card index
 * @param {number} nextIndex - Next card index
 * @returns {string} Selected connector phrase
 */
export function selectReasoningConnector(reasoning, currentIndex, nextIndex) {
  // Check for relevant tension between these positions
  const tension = reasoning.tensions?.find(t =>
    t.positions.includes(currentIndex) && t.positions.includes(nextIndex)
  );

  if (tension) {
    let key = tension.type;

    // Add direction for emotional contrasts
    if (tension.type === 'emotional-contrast') {
      const direction = reasoning.emotionalArc?.direction || 'stable';
      key = `emotional-contrast-${direction === 'ascending' ? 'ascending' : 'descending'}`;
    }

    // Add direction for action-reflection
    if (tension.type === 'action-reflection') {
      const nextEmphasis = reasoning.emphasisMap?.[nextIndex];
      key = nextEmphasis?.reasons?.includes('pivot position')
        ? 'action-reflection-to-reflection'
        : 'action-reflection-to-action';
    }

    const connectors = REASONING_CONNECTORS[key];
    if (connectors?.length > 0) {
      return pickOne(connectors);
    }
  }

  // Check for pivot-related connectors
  if (reasoning.pivotCard?.index === nextIndex) {
    return pickOne(REASONING_CONNECTORS['pivot-incoming']);
  }
  if (reasoning.pivotCard?.index === currentIndex) {
    return pickOne(REASONING_CONNECTORS['after-pivot']);
  }

  // Fall back to arc-based connectors
  const arcKey = `arc-${reasoning.narrativeArc?.key}`;
  if (REASONING_CONNECTORS[arcKey]) {
    return pickOne(REASONING_CONNECTORS[arcKey]);
  }

  return null; // Let the default connector system handle it
}

// ============================================================================
// REASONING-INFORMED OPENING
// ============================================================================

/**
 * Opening variations based on question intent
 */
const INTENT_OPENINGS = {
  decision: [
    'You stand at a crossroads, weighing your options.',
    'A choice calls for your attention.',
    'You\'re navigating a decision that matters.'
  ],
  timing: [
    'Timing feels alive here, but not fully settled yet.',
    'Readiness is part of the story here, not just the clock.',
    'Something wants to move, though the pace is still finding its shape.'
  ],
  blockage: [
    'Something is catching where movement wants to happen.',
    'There is friction here that deserves a closer look.',
    'The stuck point is not random; it is showing where the tension lives.'
  ],
  confirmation: [
    'Part of you already senses the direction, and the cards are testing its strength.',
    'The path in front of you already has a shape; this reading checks how true it feels.',
    'There is a direction here that wants clearer confirmation, not blind certainty.'
  ],
  outcome: [
    'The path ahead is forming, even if every detail is not visible yet.',
    'This reading leans toward trajectory: where the current pattern is carrying you.',
    'What comes next is already taking shape in the energy of the spread.'
  ],
  understanding: [
    'There is more here than the surface story first shows.',
    'This situation asks for clarity deeper than the obvious layer.',
    'A fuller understanding is available here if you stay with what the cards emphasize.'
  ],
  exploration: [
    'Something wants your attention, and the cards gather around it now.',
    'The energy here is open, but not empty; it already has a pulse.',
    'There is a live thread in this reading, asking to be noticed clearly.'
  ],
  open: [
    'A clear thread is already moving through this reading.',
    'The spread opens on something present and ready to be named.',
    'What stands out first is the energy pressing closest to the surface.'
  ]
};

/**
 * Build a reasoning-informed opening
 *
 * @param {string} spreadName - Name of the spread
 * @param {string} userQuestion - The user's question
 * @param {string} context - Reading context
 * @param {Object} reasoning - The reasoning chain
 * @param {Object} options - Additional options
 * @returns {string} Opening text
 */
export function buildReasoningAwareOpening(spreadName, userQuestion, context, reasoning, options = {}) {
  const parts = ['### Opening'];

  // Question-intent-aware opening
  const intentType = reasoning.questionIntent?.type || 'open';
  const question = reasoning.questionDisposition === 'specific' ? sanitizeQuestionForNarrative(userQuestion) : '';
  if (question) parts.push(`You wrote, “${question}”`);
  const requestedOpening = {
    reflection: 'As you move through the cards, notice which part of that question you see differently.',
    preparation: 'Look for one part of your preparation that you can influence.',
    action: 'Look for one step in the spread that you could try in this situation.',
    comparison: 'Consider what each option would ask of you.',
    perspective: 'Notice whether a different position changes how you see the situation.'
  }[reasoning.questionIntent?.requestedHelp];
  parts.push(requestedOpening || pickOne(INTENT_OPENINGS[intentType] || INTENT_OPENINGS.open, `intentOpening|${spreadName}|${userQuestion || ''}`));

  // Add arc preview if notable
  if (reasoning.narrativeArc?.key !== 'unfolding') {
    parts.push(`*${reasoning.narrativeArc.description}.*`);
  }

  // Add personalization bridge if available
  const safeName = sanitizeDisplayName(options.personalization?.displayName);
  if (safeName) {
    parts.push(`${safeName}, stay with what feels most alive here.`);
  }

  return parts.join('\n\n');
}

// ============================================================================
// REASONING-INFORMED CARD TEXT ENHANCEMENT
// ============================================================================

/**
 * Emphasis markers for different emphasis levels
 */
const EMPHASIS_MARKERS = {
  high: {
    prefix: '**',
    suffix: '**',
    annotation: '*This position carries particular weight in your reading.*'
  },
  moderate: {
    prefix: '',
    suffix: '',
    annotation: ''
  },
  normal: {
    prefix: '',
    suffix: '',
    annotation: ''
  }
};

/**
 * Enhance card text based on reasoning
 *
 * @param {string} baseText - The base card text from existing builder
 * @param {number} cardIndex - Index of the card
 * @param {Object} reasoning - The reasoning chain
 * @param {Object} [options] - Presentation options (e.g., proseMode)
 * @returns {Object} Enhanced text with metadata
 */
export function enhanceCardTextWithReasoning(baseText, cardIndex, reasoning, options = {}) {
  if (!reasoning) return { text: baseText, enhanced: false };

  const proseMode = isProseMode(options);
  const emphasisInfo = reasoning.emphasisMap?.[cardIndex];
  const emphasis = emphasisInfo?.emphasis || 'normal';
  const marker = EMPHASIS_MARKERS[emphasis];

  let enhancedText = baseText;
  const enhancements = [];

  // Add pivot annotation
  if (!proseMode && reasoning.pivotCard?.index === cardIndex) {
    enhancedText += `\n\n*${reasoning.pivotCard.reason}*`;
    enhancements.push('pivot');
  }

  // Add tension context
  const relevantTension = reasoning.tensions?.find(
    (t) => t.isKeyTension && t.positions.includes(cardIndex)
  );
  if (!proseMode && relevantTension && relevantTension.significance) {
    enhancedText += `\n\n*${relevantTension.significance}*`;
    enhancements.push('key-tension');
  }

  // Add emotional peak/valley annotation
  if (!proseMode && reasoning.emotionalArc?.peak?.card === reasoning.emphasisMap?.[cardIndex]?.card) {
    enhancedText += '\n\n*This card represents an emotional high point in your spread.*';
    enhancements.push('emotional-peak');
  }
  if (!proseMode && reasoning.emotionalArc?.valley?.card === reasoning.emphasisMap?.[cardIndex]?.card) {
    enhancedText += '\n\n*This card marks a point of challenge or depth in your journey.*';
    enhancements.push('emotional-valley');
  }

  // Apply emphasis markers if high
  if (!proseMode && emphasis === 'high' && marker.annotation) {
    enhancedText += `\n\n${marker.annotation}`;
    enhancements.push('high-emphasis');
  }

  return {
    text: enhancedText,
    enhanced: enhancements.length > 0,
    enhancements,
    emphasis
  };
}

// ============================================================================
// REASONING-INFORMED SYNTHESIS
// ============================================================================

/**
 * Build a reasoning-informed synthesis section
 *
 * @param {Array} cardsInfo - Array of card information
 * @param {Object} reasoning - The reasoning chain
 * @param {Object} themes - Theme analysis
 * @param {string} userQuestion - The user's question
 * @param {string} context - Reading context
 * @param {Object} [options] - Optional merge options
 * @param {string} [options.baseSynthesis] - Base synthesis text to merge into
 * @returns {string} Synthesis text
 */
function mergeReasoningIntoBase(baseText, reasoningText) {
  const base = typeof baseText === 'string' ? baseText.trim() : '';
  const reasoning = typeof reasoningText === 'string' ? reasoningText.trim() : '';
  if (!base) return reasoning;
  if (!reasoning) return base;

  const lowerBase = base.toLowerCase();
  const reminderIndex = lowerBase.lastIndexOf('remember:');
  if (reminderIndex === -1) {
    return `${base}\n\n${reasoning}`;
  }

  const before = base.slice(0, reminderIndex).trimEnd();
  const after = base.slice(reminderIndex).trimStart();
  return `${before}\n\n${reasoning}\n\n${after}`.trim();
}

export function buildReasoningSynthesis(cardsInfo, reasoning, _themes, _userQuestion, _context, options = {}) {
  void cardsInfo;
  void _themes;
  void _context;

  const baseSynthesis = typeof options.baseSynthesis === 'string' ? options.baseSynthesis : '';

  if (!reasoning) {
    return baseSynthesis || '';
  }

  const includeAgencyReminder = !baseSynthesis || !/remember:/i.test(baseSynthesis);
  const sections = [];

  // Add synthesis hooks from reasoning
  if (reasoning.synthesisHooks?.length > 0) {
    reasoning.synthesisHooks.forEach(hook => {
      sections.push(hook.text);
    });
  }

  // Add throughlines
  if (reasoning.throughlines?.length > 0) {
    sections.push('**Recurring Themes:**');
    reasoning.throughlines.forEach(throughline => {
      sections.push(`- ${throughline}`);
    });
  }

  // Add emotional arc summary
  if (reasoning.emotionalArc?.summary) {
    sections.push(`\n**Emotional Journey:** ${reasoning.emotionalArc.summary}`);
  }

  // Add narrative guidance
  if (reasoning.narrativeArc?.narrativeGuidance) {
    sections.push(`\n**Guidance:** ${reasoning.narrativeArc.narrativeGuidance}`);
  }

  // Add agency reminder when not already covered by the base synthesis
  if (includeAgencyReminder) {
    const agencyReminders = [
      '*Remember: these cards illuminate, they don\'t determine. Your choices shape what unfolds.*',
      '*These patterns suggest, they don\'t prescribe. You hold the agency to act on what resonates.*',
      '*Nothing here is fixed. The cards show a current trajectory — your decisions steer it.*',
      '*Take what speaks to you, set aside the rest. Your lived wisdom is the final compass.*'
    ];
    sections.push('\n' + pickOne(agencyReminders, `agencyReminder|${_userQuestion || ''}`));
  }

  const reasoningText = sections.join('\n');
  if (!baseSynthesis) {
    return reasoningText;
  }

  return mergeReasoningIntoBase(baseSynthesis, reasoningText);
}

// ============================================================================
// FULL READING BUILDER WITH REASONING
// ============================================================================

/**
 * Build a complete reading with reasoning chain integration
 *
 * This is the main integration function that wraps existing builders
 * and enhances their output with reasoning-aware elements.
 *
 * @param {Object} payload - Reading payload
 * @param {Function} baseBuilder - The base spread builder function
 * @param {Object} options - Additional options
 * @returns {Promise<Object>} Enhanced reading with reasoning metadata
 */
export async function buildReadingWithReasoning(payload, baseBuilder, options = {}) {
  const {
    cardsInfo,
    userQuestion,
    context,
    themes,
    spreadInfo,
    spreadKey: explicitSpreadKey
  } = payload;

  const spreadKey = explicitSpreadKey || getSpreadKey(spreadInfo?.name, spreadInfo?.key) || 'general';

  // Step 1: Build reasoning chain
  const reasoning = buildReadingReasoning(
    cardsInfo,
    userQuestion,
    context,
    themes,
    spreadKey,
    { questionDisposition: options.questionDisposition, requestedHelp: options.requestedHelp }
  );

  // Step 2: Attach reasoning to payload for builder access
  const enhancedPayload = {
    ...payload,
    reasoning
  };

  // Step 3: Call base builder (if reasoning-aware, it will use the reasoning)
  const baseReading = await baseBuilder(enhancedPayload, {
    ...options,
    reasoning
  });

  // Step 4: If base reading is just a string, wrap it
  const reading = typeof baseReading === 'string'
    ? baseReading
    : baseReading.reading || baseReading;

  // Step 5: Return enhanced result
  return {
    reading,
    reasoning: {
      questionIntent: reasoning.questionIntent,
      narrativeArc: reasoning.narrativeArc,
      tensions: reasoning.tensions.slice(0, 3), // Top tensions only
      throughlines: reasoning.throughlines,
      pivotCard: reasoning.pivotCard ? {
        card: reasoning.pivotCard.card,
        position: reasoning.pivotCard.position,
        reason: reasoning.pivotCard.reason
      } : null,
      emotionalArc: reasoning.emotionalArc ? {
        start: reasoning.emotionalArc.start,
        end: reasoning.emotionalArc.end,
        direction: reasoning.emotionalArc.direction,
        summary: reasoning.emotionalArc.summary
      } : null
    },
    prompts: null,
    usage: null
  };
}

// ============================================================================
// REASONING CHAIN FORMATTER (for debugging/logging)
// ============================================================================

/**
 * Format reasoning chain as human-readable text
 *
 * @param {Object} reasoning - The reasoning chain
 * @returns {string} Formatted reasoning summary
 */
export function formatReasoningChain(reasoning) {
  if (!reasoning) return '[No reasoning chain]';

  const lines = ['=== REASONING CHAIN ===', ''];

  // Question intent
  lines.push(`QUESTION INTENT: ${reasoning.questionIntent?.type || 'unknown'}`);
  if (reasoning.questionIntent?.focus) {
    lines.push(`  Focus: ${reasoning.questionIntent.focus}`);
  }
  if (reasoning.questionIntent?.urgency) {
    lines.push(`  Urgency: ${reasoning.questionIntent.urgency}`);
  }
  lines.push('');

  // Narrative arc
  lines.push(`NARRATIVE ARC: ${reasoning.narrativeArc?.name || 'Unknown'}`);
  lines.push(`  ${reasoning.narrativeArc?.description || ''}`);
  lines.push(`  Emphasis: ${reasoning.narrativeArc?.emphasis || ''}`);
  lines.push('');

  // Tensions
  if (reasoning.tensions?.length > 0) {
    lines.push(`TENSIONS (${reasoning.tensions.length}):`);
    reasoning.tensions.slice(0, 3).forEach((t, i) => {
      lines.push(`  ${i + 1}. [${t.type}] ${t.cards.join(' ↔ ')}`);
      lines.push(`     ${t.description}`);
      if (t.isKeyTension) lines.push(`     ⭐ KEY TENSION`);
    });
    lines.push('');
  }

  // Pivot card
  if (reasoning.pivotCard) {
    lines.push(`PIVOT CARD: ${reasoning.pivotCard.card} in ${reasoning.pivotCard.position}`);
    lines.push(`  ${reasoning.pivotCard.reason}`);
    lines.push('');
  }

  // Emotional arc
  if (reasoning.emotionalArc) {
    lines.push(`EMOTIONAL ARC: ${reasoning.emotionalArc.start} → ${reasoning.emotionalArc.end}`);
    lines.push(`  Direction: ${reasoning.emotionalArc.direction}`);
    lines.push(`  ${reasoning.emotionalArc.summary || ''}`);
    lines.push('');
  }

  // Throughlines
  if (reasoning.throughlines?.length > 0) {
    lines.push('THROUGHLINES:');
    reasoning.throughlines.forEach(t => lines.push(`  - ${t}`));
    lines.push('');
  }

  // Emphasis map
  if (reasoning.emphasisMap?.length > 0) {
    const highEmphasis = reasoning.emphasisMap.filter(e => e.emphasis === 'high');
    if (highEmphasis.length > 0) {
      lines.push('HIGH EMPHASIS POSITIONS:');
      highEmphasis.forEach(e => {
        lines.push(`  - ${e.card} (${e.position}): ${e.reasons.join(', ')}`);
      });
      lines.push('');
    }
  }

  lines.push('=== END REASONING ===');
  return lines.join('\n');
}

// ============================================================================
// EXPORTS
// ============================================================================

export {
  buildReadingReasoning
} from './reasoning.js';
