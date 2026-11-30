import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeReadingQuestion } from '../functions/lib/readingQuestionContext.js';
import { EXAMPLE_QUESTIONS } from '../src/data/exampleQuestions.js';

test('the complete wording distinguishes an open prompt from an unfamiliar subject', () => {
  assert.equal(describeReadingQuestion().questionDisposition, 'absent');
  for (const open of [
    'Any guidance for this week?', 'What do I need to know?', 'What should I focus on this week?',
    'What energy do I need right now?', 'What’s blocking my progress right now?',
    'What lesson is this situation offering me this season?', 'What is one step I can take this week to move forward?',
    'Which path deserves attention?', 'Which path deserves closer consideration?',
    'What do I most need to understand right now?', 'What needs a one-card check-in today?',
    'Which path fits?', 'What should I keep in mind this week?', 'Any advice for the next few days?',
    'I am not asking about my job.'
  ]) assert.equal(describeReadingQuestion(open).questionDisposition, 'open', open);
  for (const specific of [
    'Violin audition?', 'What should I focus on this week for my audition?',
    '¿Cómo puedo prepararme para mi audición de violín?', '私のオーディションに向けて何を練習すればよいですか？',
    'I am not asking about my job. I want to learn the viola.', 'Which path deserves attention before my recital?',
    'What should I keep in mind for the next few days of my internship?',
    'What do I most need to understand about the merger right now?', 'Which path fits my audition schedule?',
    'What pattern is emerging for me this week at rehearsal?', 'What do I need to understand about this decision to move?'
  ]) assert.equal(describeReadingQuestion(specific).questionDisposition, 'specific', specific);
});

test('example questions defer to context only when they leave the subject open', () => {
  assert.deepEqual(EXAMPLE_QUESTIONS.map(text => describeReadingQuestion(text).questionDisposition),
    ['open', 'specific', 'specific', 'open', 'open']);
});

test('requested help has an independent, conservative classification', () => {
  for (const [question, help] of [
    ['What should I reflect on about my career?', 'reflection'],
    ['Help me compare these rehearsal spaces.', 'comparison'],
    ['What simple step could help me prepare for my violin audition?', 'action'],
    ['How could I prepare for an audition?', 'preparation'],
    ['My teacher told me to reflect on the last audition. How can I prepare for the next one?', 'preparation'],
    ["I don't want a next step. Help me reflect on my audition.", 'reflection'],
    ['How can I prepare for an audition without astrology?', 'preparation'],
    ['What perspective would help with rehearsal?', 'perspective'],
    ["Please don't compare the options. How can I prepare for my audition?", 'preparation'],
    ['Please do not compare the options, and how can I prepare?', 'preparation'],
    ['What are my next steps, and please do not give me next steps?', null],
    ['Please do not give me advice, discuss my choices, and compare my options.', null],
    ['Please do not reflect, compare, or reframe my job offers.', null],
    ['Help me compare my offers. Please do not reflect, compare, or reframe them.', null],
    ['Please do not reflect, compare, or reframe my offers, but help me prepare.', 'preparation'],
    ['Please do not reflect, compare, or reframe my offers, and how can I prepare?', 'preparation'],
    ['Please do not give me next steps; help me reflect on my audition.', 'reflection'],
    ['I do not want next steps, just help me prepare for my audition.', 'preparation'],
    ['Could you please not compare the options?', null],
    ['What are my next steps? Actually, please do not give me next steps.', null],
    ["Help me compare the options. Actually, don't give me advice or compare them.", null],
    ['How can I best prepare for auditions?', 'preparation'],
    ['How can I better understand my reaction?', 'perspective'],
    ['What would help me prepare when my judges compare me with my sister?', 'preparation'],
    ['How do I prepare for an audition when judges compare me with my sister?', 'preparation'],
    ['How do I stop myself from trying to compare my life to theirs?', null],
    ['What do they want me to prepare for?', null],
    ['My audition is Tuesday.', null]
  ]) assert.equal(describeReadingQuestion(question).requestedHelp, help, question);
});
