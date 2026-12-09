import assert from 'node:assert/strict';
import { afterEach, describe, test } from 'node:test';

import { createToolRoundTripStream } from '../functions/api/reading-followup.js';

function formatOpenAIEvent(event, data) {
  return `event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`;
}

function createMockOpenAIStream(eventChunks, completedResponse = { status: 'completed' }) {
  eventChunks = [...eventChunks, formatOpenAIEvent('response.completed', { response: completedResponse })];
  const encoder = new TextEncoder();
  let index = 0;

  return new ReadableStream({
    pull(controller) {
      if (index >= eventChunks.length) {
        controller.close();
        return;
      }
      controller.enqueue(encoder.encode(eventChunks[index]));
      index += 1;
    }
  });
}

async function collectSseEvents(stream) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const events = [];
  let buffer = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() || '';

      for (const block of blocks) {
        if (!block.trim()) continue;

        const lines = block.split(/\r?\n/);
        let eventType = '';
        let eventData = '';

        for (const line of lines) {
          if (line.startsWith('event:')) {
            eventType = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            eventData = line.slice(5).trim();
          }
        }

        let parsed = null;
        try {
          parsed = eventData ? JSON.parse(eventData) : null;
        } catch {
          parsed = eventData || null;
        }

        events.push({ eventType, data: parsed });
      }
    }
  } finally {
    reader.releaseLock();
  }

  return events;
}

const env = {
  OPENAI_BASE_URL: 'https://example.test',
  OPENAI_API_KEY: 'test-key',
  OPENAI_MODEL: 'test-model',
};

const tools = [
  {
    type: 'function',
    name: 'save_memory_note',
    description: 'test tool',
    parameters: { type: 'object', properties: {}, required: [] }
  }
];

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('createToolRoundTripStream', () => {
  test('streams deltas directly when no tool calls occur', async () => {
    const openaiEvents = [
      formatOpenAIEvent('response.output_text.delta', { delta: 'Hello ' }),
      formatOpenAIEvent('response.output_text.delta', { delta: 'world!' })
    ];

    let callCount = 0;
    globalThis.fetch = async () => {
      callCount += 1;
      if (callCount !== 1) {
        throw new Error('Unexpected continuation request');
      }
      return new Response(createMockOpenAIStream(openaiEvents), { status: 200 });
    };

    const stream = createToolRoundTripStream(env, {
      instructions: 'sys',
      userInput: 'q',
      tools,
      maxTokens: 50,
      verbosity: 'medium',
      requestId: 'req-test',
      onToolCall: async () => ({ success: true })
    });

    const events = await collectSseEvents(stream);
    const deltas = events.filter(e => e.eventType === 'delta').map(e => e.data?.text);
    const dones = events.filter(e => e.eventType === 'done').map(e => e.data);

    assert.deepEqual(deltas, ['Hello ', 'world!']);
    assert.equal(dones.length, 1);
    assert.equal(dones[0].fullText, 'Hello world!');
    assert.equal(dones[0].isEmpty, false);
  });

  test('executes tool calls then streams continuation text with a single done event', async () => {
    const memoryArgs = {
      text: 'User prefers concise answers.',
      category: 'communication',
      keywords: ['concise']
    };

    const initialOpenAIEvents = [
      formatOpenAIEvent('response.output_item.added', {
        item: { type: 'function_call', call_id: 'call-1', name: 'save_memory_note' }
      }),
      formatOpenAIEvent('response.function_call_arguments.delta', {
        call_id: 'call-1',
        delta: JSON.stringify(memoryArgs)
      }),
      formatOpenAIEvent('response.function_call_arguments.done', { call_id: 'call-1' })
    ];

    const continuationOpenAIEvents = [
      formatOpenAIEvent('response.output_text.delta', { delta: 'Answer ' }),
      formatOpenAIEvent('response.output_text.delta', { delta: 'text' })
    ];

    const toolCalls = [];
    let callCount = 0;
    globalThis.fetch = async (_url, init) => {
      callCount += 1;
      const body = JSON.parse(init?.body || '{}');

      assert.equal(body.reasoning.effort, 'high', 'every turn keeps the submitted effort');
      if (callCount === 1) {
        return new Response(createMockOpenAIStream(initialOpenAIEvents), { status: 200 });
      }

      if (callCount === 2) {
        assert.ok(Array.isArray(body.input), 'Continuation should send conversation array');
        return new Response(createMockOpenAIStream(continuationOpenAIEvents), { status: 200 });
      }

      throw new Error('Unexpected extra fetch call');
    };

    const stream = createToolRoundTripStream(env, {
      instructions: 'sys',
      userInput: 'q',
      tools,
      maxTokens: 50,
      reasoningEffort: 'high',
      verbosity: 'medium',
      requestId: 'req-test',
      onToolCall: async (callId, name, args) => {
        toolCalls.push({ callId, name, args });
        return { success: true };
      }
    });

    const events = await collectSseEvents(stream);
    const deltas = events.filter(e => e.eventType === 'delta').map(e => e.data?.text);
    const dones = events.filter(e => e.eventType === 'done').map(e => e.data);

    assert.deepEqual(toolCalls, [{ callId: 'call-1', name: 'save_memory_note', args: memoryArgs }]);
    assert.deepEqual(deltas, ['Answer ', 'text']);
    assert.equal(dones.length, 1, 'Should emit exactly one done event');
    assert.equal(dones[0].fullText, 'Answer text');
    assert.equal(dones[0].isEmpty, false);
  });

  test('falls back to the visible text and tool call when the stream reports no output items', async () => {
    const memoryArgs = {
      text: 'User prefers concise answers.',
      category: 'communication',
      keywords: ['concise']
    };

    const initialOpenAIEvents = [
      formatOpenAIEvent('response.output_text.delta', { delta: 'Preface ' }),
      formatOpenAIEvent('response.output_item.added', {
        item: { type: 'function_call', call_id: 'call-1', name: 'save_memory_note' }
      }),
      formatOpenAIEvent('response.function_call_arguments.delta', {
        call_id: 'call-1',
        delta: JSON.stringify(memoryArgs)
      }),
      formatOpenAIEvent('response.function_call_arguments.done', { call_id: 'call-1' })
    ];

    const continuationOpenAIEvents = [
      formatOpenAIEvent('response.output_text.delta', { delta: 'continued' })
    ];

    let callCount = 0;
    globalThis.fetch = async (_url, init) => {
      callCount += 1;
      const body = JSON.parse(init?.body || '{}');

      if (callCount === 1) {
        return new Response(createMockOpenAIStream(initialOpenAIEvents), { status: 200 });
      }

      if (callCount === 2) {
        assert.ok(Array.isArray(body.input), 'Continuation should send conversation array');
        assert.equal(body.input[0]?.role, 'user');
        assert.equal(body.input[1]?.role, 'assistant');
        assert.equal(body.input[1]?.content, 'Preface ');
        return new Response(createMockOpenAIStream(continuationOpenAIEvents), { status: 200 });
      }

      throw new Error('Unexpected extra fetch call');
    };

    const stream = createToolRoundTripStream(env, {
      instructions: 'sys',
      userInput: 'q',
      tools,
      maxTokens: 50,
      verbosity: 'medium',
      requestId: 'req-test',
      onToolCall: async () => ({ success: true })
    });

    const events = await collectSseEvents(stream);
    const deltas = events.filter(e => e.eventType === 'delta').map(e => e.data?.text);
    const dones = events.filter(e => e.eventType === 'done').map(e => e.data);

    assert.deepEqual(deltas, ['Preface ', 'continued']);
    assert.equal(dones.length, 1);
    assert.equal(dones[0].fullText, 'Preface continued');
    assert.equal(dones[0].isEmpty, false);
  });

  // Reasoning survives a tool call only when the next request repeats the original
  // input and every output item in order; on GPT-6.2 an edited prefix drops it.
  test('continues after a tool call by replaying the original input and every output item', async () => {
    const memoryArgs = JSON.stringify({ text: 'User prefers concise answers.', category: 'communication', keywords: ['concise'] });
    const reasoning = { id: 'rs_1', type: 'reasoning', summary: [], encrypted_content: 'opaque-reasoning' };
    const preface = {
      id: 'msg_1', type: 'message', role: 'assistant', status: 'completed', phase: 'commentary',
      content: [{ type: 'output_text', text: 'Noted. ', annotations: [] }]
    };
    const functionCall = {
      id: 'fc_1', type: 'function_call', status: 'completed', call_id: 'call-1', name: 'save_memory_note', arguments: memoryArgs
    };
    const initialOpenAIEvents = [
      formatOpenAIEvent('response.output_item.added', { output_index: 0, item: { id: 'rs_1', type: 'reasoning', summary: [] } }),
      formatOpenAIEvent('response.output_item.done', { output_index: 0, item: reasoning }),
      formatOpenAIEvent('response.output_item.added', { output_index: 1, item: { ...preface, status: 'in_progress', content: [] } }),
      formatOpenAIEvent('response.output_text.delta', { item_id: 'msg_1', output_index: 1, content_index: 0, delta: 'Noted. ' }),
      formatOpenAIEvent('response.output_text.done', { item_id: 'msg_1', output_index: 1, content_index: 0, text: 'Noted. ' }),
      formatOpenAIEvent('response.output_item.done', { output_index: 1, item: preface }),
      formatOpenAIEvent('response.output_item.added', { output_index: 2, item: { ...functionCall, status: 'in_progress', arguments: '' } }),
      formatOpenAIEvent('response.function_call_arguments.delta', { item_id: 'fc_1', output_index: 2, delta: memoryArgs }),
      formatOpenAIEvent('response.function_call_arguments.done', { item_id: 'fc_1', output_index: 2, arguments: memoryArgs }),
      formatOpenAIEvent('response.output_item.done', { output_index: 2, item: functionCall })
    ];
    // created_by is output-only provenance and is not valid input.
    const completedResponse = {
      status: 'completed',
      output: [{ ...reasoning, created_by: 'model' }, preface, { ...functionCall, created_by: 'model' }]
    };

    const bodies = [];
    globalThis.fetch = async (_url, init) => {
      bodies.push(JSON.parse(init?.body || '{}'));
      if (bodies.length === 1) {
        return new Response(createMockOpenAIStream(initialOpenAIEvents, completedResponse), { status: 200 });
      }
      if (bodies.length === 2) {
        return new Response(createMockOpenAIStream([
          formatOpenAIEvent('response.output_text.delta', { delta: 'Answer text' })
        ]), { status: 200 });
      }
      throw new Error('Unexpected extra fetch call');
    };

    const stream = createToolRoundTripStream(env, {
      instructions: 'sys',
      userInput: 'q',
      tools,
      maxTokens: 50,
      reasoningEffort: 'high',
      verbosity: 'medium',
      requestId: 'req-test',
      onToolCall: async () => ({ success: true })
    });

    const events = await collectSseEvents(stream);

    assert.deepEqual(bodies[0].input, [{ role: 'user', content: 'q' }]);
    assert.deepEqual(bodies[1].input, [
      { role: 'user', content: 'q' },
      reasoning,
      preface,
      functionCall,
      { type: 'function_call_output', call_id: 'call-1', output: '{"success":true}' }
    ]);
    assert.deepEqual(events.filter(e => e.eventType === 'done').map(e => e.data.fullText), ['Noted. Answer text']);
  });

  // Tool definitions render ahead of the conversation, so dropping them on the
  // continuation would change everything before the replayed reasoning.
  test('keeps the tool definitions on the continuation and only stops new calls', async () => {
    const bodies = [];
    globalThis.fetch = async (_url, init) => {
      bodies.push(JSON.parse(init?.body || '{}'));
      if (bodies.length === 1) {
        return new Response(createMockOpenAIStream([
          formatOpenAIEvent('response.output_item.added', {
            item: { type: 'function_call', call_id: 'call-1', name: 'save_memory_note' }
          }),
          formatOpenAIEvent('response.function_call_arguments.delta', { call_id: 'call-1', delta: '{}' }),
          formatOpenAIEvent('response.function_call_arguments.done', { call_id: 'call-1' })
        ]), { status: 200 });
      }
      return new Response(createMockOpenAIStream([
        formatOpenAIEvent('response.output_text.delta', { delta: 'Answer' })
      ]), { status: 200 });
    };

    const stream = createToolRoundTripStream(env, {
      instructions: 'sys',
      userInput: 'q',
      tools,
      maxTokens: 50,
      verbosity: 'medium',
      requestId: 'req-test',
      onToolCall: async () => ({ success: true })
    });
    await collectSseEvents(stream);

    assert.equal(bodies.length, 2);
    assert.deepEqual(bodies[0].tools, tools);
    assert.equal(Object.hasOwn(bodies[0], 'tool_choice'), false);
    assert.deepEqual(bodies[1].tools, tools);
    assert.equal(bodies[1].tool_choice, 'none');
  });
});
