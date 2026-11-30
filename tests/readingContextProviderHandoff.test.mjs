import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { resolveContextSelection } from '../functions/lib/contextDetection.js';
import { getPassagesForPattern } from '../functions/lib/knowledgeBase.js';
import { runNarrativeBackend } from '../functions/lib/narrativeBackends.js';
import { resolveReadingCards } from '../functions/lib/readingCardResolution.js';
import { performSpreadAnalysis } from '../functions/lib/spreadAnalysisOrchestrator.js';
import { modelReadingForRequest } from './helpers/canonicalScenes.mjs';
import { claudeSseResponse, CLAUDE_API_URL_PREFIX } from './helpers/claudeSse.mjs';
import { withGraphRAGRemediationCase } from '../scripts/evaluation/verifyNarrativePromptAssembly.js';

const env = {
  GRAPHRAG_ENABLED: 'true',
  OPENAI_API_KEY: 'offline', OPENAI_BASE_URL: 'https://openai.invalid',
  ANTHROPIC_API_KEY: 'offline',
  MODAL_PROXY_TOKEN: 'offline', MODAL_ENDPOINT_URL: 'https://modal.invalid', MODAL_STREAM: 'false'
};
const providers = ['openai-native', 'claude-api', 'modal-qwen'];
const focusAreas = ['Romance'];
const recoveryQuestion = 'How can I seek support for my addiction recovery?';
const birthdayQuestion = 'How can I seek support for my guilt about missing a birthday?';
const spreadInfo = { key: 'threeCard', name: 'Three-Card Story' };
const cardsInfo = resolveReadingCards(['The Devil', 'The Lovers', 'Three of Cups'].map((card, i) => ({
  card, position: ['Past', 'Present', 'Future'][i], orientation: 'Upright'
})));
const recoveryPassage = getPassagesForPattern('dyad', '15-6').passages.find(row => row.context === 'addiction').text;
const recoveryOpening = recoveryPassage.split('. ')[0];

async function prepare(userQuestion, reflectionsText) {
  const contextSelection = resolveContextSelection({ userQuestion, reflectionsText, focusAreas, cardsInfo }, spreadInfo.key);
  const analysis = await performSpreadAnalysis(spreadInfo, cardsInfo, {
    userQuestion, reflectionsText, contextSelection, subscriptionTier: 'plus', enableSemanticScoring: false
  }, 'offline-reading-handoff', env);
  return {
    userQuestion, reflectionsText, context: contextSelection.context, contextSelection, cardsInfo, spreadInfo, analysis,
    subscriptionTier: 'plus', deckStyle: 'rws-1909', personalization: { focusAreas },
    memories: [
      { id: 'meal', category: 'general', scope: 'global', text: 'I prefer simple meals' },
      { id: 'style', category: 'communication', scope: 'global', text: 'I prefer concise explanations' }
    ]
  };
}

// Intercept the actual serialized request, including the Claude SDK transport.
function interceptProvider(t, provider) {
  let captured;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const body = JSON.parse(options.body);
    const reading = modelReadingForRequest(body, 'A synthetic reading.');
    if (provider === 'claude-api') {
      assert.ok(String(url).startsWith(CLAUDE_API_URL_PREFIX));
      captured = { system: body.system, user: body.messages[0].content };
      return claudeSseResponse(reading);
    }
    if (provider === 'openai-native') {
      assert.equal(new URL(url).hostname, 'openai.invalid');
      captured = { system: body.instructions, user: body.input };
      return Response.json({ model: 'offline', output_text: reading });
    }
    assert.equal(new URL(url).hostname, 'modal.invalid');
    captured = {
      system: body.messages.find(message => message.role === 'system').content,
      user: body.messages.find(message => message.role === 'user').content
    };
    return Response.json({ model: 'offline', choices: [{ message: { content: reading }, finish_reason: 'stop' }] });
  });
  return () => captured;
}

const cases = [
  { name: 'birthday guilt', question: birthdayQuestion },
  { name: 'affirmed recovery', question: recoveryQuestion, recovery: true },
  { name: 'explicit exclusion', question: 'Please do not frame this as addiction. ' + birthdayQuestion },
  { name: 'third-party circumstances', question: 'How can I seek support for my brother who is struggling with addiction?' },
  { name: 'audition', question: 'What simple step could help me prepare for my violin audition?', help: /Requested help: one manageable step/, localHelp: /one step in the spread/i, excludeMealMemory: true },
  {
    name: 'explicitly declined comparison and next steps',
    question: 'Please do not compare the options or give me next steps. How can I prepare for my audition?',
    help: /Requested help: preparation/, localHelp: /part of your preparation/i
  },
  {
    name: 'shared pronoun in an unrelated note',
    question: 'How can we prepare for our violin audition?', reflectionsText: 'We prefer simple meals.',
    excludeMealMemory: true
  },
  { name: 'career reflection', question: 'What should I reflect on about my career?', help: /Requested help: reflection/, localHelp: /which part of that question you see differently/i },
  { name: 'open question', question: 'Any guidance?', savedFocus: true },
  { name: 'stale prefetch', question: birthdayQuestion, stale: true }
];

for (const row of cases) {
  test(`preserves current context through provider handoff and local fallback for ${row.name}`, async t => {
    for (const method of ['log', 'warn']) t.mock.method(console, method, () => {});
    t.mock.method(globalThis, 'fetch', () => assert.fail('analysis and local composition must remain offline'));
    const payload = await prepare(row.question, row.reflectionsText);
    const analysis = row.stale ? (await prepare(recoveryQuestion)).analysis : payload.analysis;
    const selected = analysis.graphRAGPayload.passages.some(passage => passage.context === 'addiction');
    assert.equal(selected, Boolean(row.recovery || row.stale), 'pre-assembly selection');
    if (row.stale) payload.analysis.graphRAGPayload = analysis.graphRAGPayload;

    for (const provider of providers) {
      await t.test(provider, async subtest => {
        const getRequest = interceptProvider(subtest, provider);
        const result = await runNarrativeBackend(provider, env, structuredClone(payload), 'offline-reading-handoff');
        const { user, system } = getRequest();
        assert.ok(user.includes(row.question), 'original question on wire');
        assert.equal(user.includes(recoveryOpening), Boolean(row.recovery), 'specialized framing in user content');
        if (row.recovery) assert.ok(user.includes(recoveryPassage), 'complete eligible reference');
        assert.ok(!system.includes(recoveryOpening));
        assert.equal(user.includes('Saved interests: Romance'), Boolean(row.savedFocus));
        if (row.help) assert.match(user, row.help);
        if (row.excludeMealMemory) {
          assert.ok(!user.includes('I prefer simple meals'));
          assert.ok(user.includes('I prefer concise explanations'));
        }
        if (row.stale) {
          assert.equal(result.promptMeta.graphRAG.includedInPrompt, false);
          assert.equal(result.promptMeta.graphRAG.passagesUsedInPrompt, 0);
          assert.equal(result.promptMeta.graphRAG.inapplicablePassageCount, 1);
          assert.equal(result.promptMeta.graphRAG.truncatedPassages ?? 0, 0);
          assert.equal(result.promptMeta.graphRAG.skippedReason, 'no_applicable_passages');
        }
      });
    }
    for (const debug of [false, true]) {
      const result = await runNarrativeBackend('local-composer', {
        ...env, LOCAL_COMPOSER_APPEND_GRAPHRAG_DEBUG: String(debug)
      }, structuredClone(payload), 'offline-local-handoff');
      assert.equal(result.reading.includes(recoveryOpening), Boolean(row.recovery && debug));
      assert.equal(result.reading.includes('Romance'), Boolean(row.savedFocus));
      assert.equal(result.promptMeta.graphRAG.passagesUsedInPrompt, 0);
      if (row.help) {
        assert.ok(result.reading.includes(row.question));
        assert.match(result.reading, row.localHelp);
      }
    }
  });
}

test('the budgeted preparation reading keeps both reader intent and graph summary', async t => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(globalThis, 'fetch', () => assert.fail('fixture preparation must remain offline'));
  const fixtures = JSON.parse(readFileSync(new URL('./fixtures/graph-rag-remediation-v1-cases.json', import.meta.url)));
  const row = fixtures.cases.find(fixture => fixture.id === 'remediation-budget-summary');
  await withGraphRAGRemediationCase(row, async (payload, fixtureEnv) => {
    for (const provider of ['openai-native', 'claude-api']) {
      await t.test(provider, async subtest => {
        const getRequest = interceptProvider(subtest, provider);
        const result = await runNarrativeBackend(provider, { ...env, ...fixtureEnv }, structuredClone(payload), row.id);
        const { user } = getRequest();
        assert.match(user, /Requested help: preparation/);
        assert.match(user, /TABLEU TAROT PATTERN SUMMARY/);
        assert.equal(result.promptMeta.sourceUsage.graphRAG.mode, 'summary');
        assert.equal(result.promptMeta.graphRAG.includedInPrompt, true);
        assert.equal(result.promptMeta.graphRAG.passagesUsedInPrompt, 0);
      });
    }
  });
});
