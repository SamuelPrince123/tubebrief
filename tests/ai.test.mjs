import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AiError,
  buildTimestampedTranscript,
  sanitizeAiSummary,
  summarizeWithAI,
  GEMINI_DEFAULT_MODEL,
} from '../public/js/ai.js';
import { summarizeTranscript } from '../public/js/summarizer.js';

const SEGMENTS = Array.from({ length: 30 }, (_, index) => ({
  start: index * 6,
  duration: 5,
  text: `Sentence number ${index + 1} explains how neural networks use weights and activations to learn patterns from data.`,
}));

const VIDEO = {
  title: 'But what is a neural network?',
  author: '3Blue1Brown',
  lengthSeconds: 180,
};

const TRANSCRIPT = {
  segments: SEGMENTS,
  text: SEGMENTS.map((s) => s.text).join(' '),
};

function localSummary() {
  return summarizeTranscript({
    segments: SEGMENTS,
    text: TRANSCRIPT.text,
    title: VIDEO.title,
    duration: VIDEO.lengthSeconds,
    length: 'balanced',
  });
}

function goodRaw() {
  return {
    tldr: 'Neural networks map inputs to outputs by layering weighted neurons.',
    keyPoints: ['Neurons hold activations.', 'Weights decide how strongly signals pass.', 'Training tunes weights.'],
    actionItems: ['Pause after each chapter and sketch the network.'],
    audience: 'Students meeting neural networks for the first time.',
    chapters: [
      { start: 105, title: 'Training', summary: 'Lowering the loss with gradient descent.' },
      { start: 0, title: 'Neurons and activations', summary: 'What each unit stores.' },
      { start: 55, title: 'Weights and layers', summary: 'How signals combine.' },
    ],
    keywords: ['neural networks', 'weights', 'activation', 'gradient descent'],
  };
}

function withFetch(handler, run) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    return handler(String(url), options, calls.length);
  };
  return Promise.resolve()
    .then(run)
    .finally(() => {
      globalThis.fetch = original;
    })
    .then((value) => ({ value, calls }));
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

test('buildTimestampedTranscript adds timestamps and caps very long input', () => {
  const { text, truncated } = buildTimestampedTranscript(SEGMENTS);
  assert.match(text, /^\[0:00\] Sentence number 1/);
  assert.match(text, /\n\[0:18\] /, 'should open a new line roughly every 45 words');
  assert.match(text, /\n\[2:42\] Sentence number 28/);
  assert.equal(truncated, false);

  const short = buildTimestampedTranscript(SEGMENTS, 300);
  assert.equal(short.truncated, true);
  assert.ok(short.text.length <= 300);
  assert.match(short.text, /^\[0:00\] Sentence number 1/);

  assert.deepEqual(buildTimestampedTranscript([]), { text: '', truncated: false, chars: 0 });
});

test('sanitizeAiSummary normalizes, clamps and falls back field by field', () => {
  const local = localSummary();
  const cleaned = sanitizeAiSummary(
    {
      tldr: '  Neural   networks layer neurons. ',
      keyPoints: ['  Point one. ', '', 42, 'Point two.'],
      actionItems: ['Do one thing.'],
      audience: ' Beginners ',
      chapters: [
        { start: 9999, title: 'Later', summary: 'After the end.' },
        { start: -5, title: 'Start', summary: 'The beginning.' },
        { start: 'not a number', title: '', summary: '' },
      ],
      keywords: ['Weights', 'weights', '', 'Training'],
    },
    local,
    { model: 'Gemini · gemini-2.5-flash', provider: 'gemini', durationSeconds: 180 },
  );

  assert.equal(cleaned.engine, 'ai');
  assert.equal(cleaned.model, 'Gemini · gemini-2.5-flash');
  assert.equal(cleaned.tldr, 'Neural networks layer neurons.');
  assert.deepEqual(cleaned.keyPoints, ['Point one.', 'Point two.']);
  assert.deepEqual(cleaned.actionItems, ['Do one thing.']);
  assert.equal(cleaned.audience, 'Beginners');
  assert.deepEqual(
    cleaned.chapters.map((c) => [c.start, c.title]),
    [
      [0, 'Start'],
      [180, 'Later'],
    ],
  );
  assert.deepEqual(cleaned.keywords, ['Weights', 'weights', 'Training']);

  const empty = sanitizeAiSummary({}, local, { model: 'AI', provider: 'openai', durationSeconds: 180 });
  assert.equal(empty.tldr, local.tldr);
  assert.deepEqual(empty.keyPoints, local.keyPoints);
  assert.deepEqual(empty.chapters, local.chapters);
  assert.deepEqual(empty.keywords, local.keywords);
  assert.deepEqual(empty.actionItems, []);
  assert.equal(empty.audience, '');
});

test('summarizeWithAI requires an API key before calling the network', async () => {
  await assert.rejects(
    () => summarizeWithAI({ video: VIDEO, transcript: TRANSCRIPT, length: 'balanced', ai: { provider: 'gemini', apiKey: '' }, localFallback: localSummary() }),
    (error) => error instanceof AiError && error.code === 'AI_NO_KEY',
  );
});

test('Gemini request shape and response parsing', async () => {
  const { value, calls } = await withFetch(
    () =>
      jsonResponse({
        candidates: [
          {
            content: {
              parts: [
                { text: 'pre' },
                { text: '{"tldr":"this part is a thought and must be ignored"}', thought: true },
                { text: JSON.stringify(goodRaw()) },
              ],
            },
          },
        ],
      }),
    () =>
      summarizeWithAI({
        video: VIDEO,
        transcript: TRANSCRIPT,
        length: 'concise',
        ai: { provider: 'gemini', apiKey: 'test-key', geminiModel: 'gemini-2.5-flash' },
        localFallback: localSummary(),
      }),
  );

  assert.equal(calls.length, 1);
  const request = calls[0];
  assert.equal(
    request.url,
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent`,
  );
  assert.equal(request.options.method, 'POST');
  assert.equal(request.options.headers['x-goog-api-key'], 'test-key');
  const body = JSON.parse(request.options.body);
  assert.equal(body.generationConfig.responseMimeType, 'application/json');
  assert.equal(body.generationConfig.responseSchema.type, 'OBJECT');
  assert.deepEqual(body.generationConfig.responseSchema.required, ['tldr', 'keyPoints', 'chapters', 'keywords']);
  assert.match(body.systemInstruction.parts[0].text, /Use ONLY facts stated in the transcript/);
  assert.match(body.contents[0].parts[0].text, /Video title: But what is a neural network\?/);
  assert.match(body.contents[0].parts[0].text, /Requested depth: concise/);
  assert.match(body.contents[0].parts[0].text, /\[0:00\] Sentence number 1/);

  assert.equal(value.engine, 'ai');
  assert.equal(value.model, 'Gemini · gemini-2.5-flash');
  assert.deepEqual(
    value.chapters.map((c) => c.title),
    ['Neurons and activations', 'Weights and layers', 'Training'],
  );
  assert.equal(value.actionItems.length, 1);
});

test('OpenAI-compatible request retries without response_format when needed', async () => {
  const { value, calls } = await withFetch(
    (url, options) => {
      const body = JSON.parse(options.body);
      if (body.response_format) {
        return jsonResponse({ error: { message: 'Unknown parameter: response_format (json mode not supported)' } }, 400);
      }
      return jsonResponse({ choices: [{ message: { content: '```json\n' + JSON.stringify(goodRaw()) + '\n```' } }] });
    },
    () =>
      summarizeWithAI({
        video: VIDEO,
        transcript: TRANSCRIPT,
        length: 'balanced',
        ai: {
          provider: 'openai',
          apiKey: 'sk-test',
          openaiModel: 'llama-test',
          openaiBaseUrl: 'https://example.test/v1/',
        },
        localFallback: localSummary(),
      }),
  );

  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://example.test/v1/chat/completions');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer sk-test');
  assert.deepEqual(JSON.parse(calls[0].options.body).response_format, { type: 'json_object' });
  assert.equal(JSON.parse(calls[1].options.body).response_format, undefined);
  assert.equal(value.engine, 'ai');
  assert.equal(value.model, 'llama-test');
  assert.equal(value.provider, 'openai');
  assert.match(value.tldr, /Neural networks map inputs/);
});

test('provider failures surface as friendly AiError codes', async () => {
  await withFetch(
    () => jsonResponse({ error: { message: 'API key not valid.' } }, 401),
    async () => {
      await assert.rejects(
        () =>
          summarizeWithAI({
            video: VIDEO,
            transcript: TRANSCRIPT,
            length: 'balanced',
            ai: { provider: 'gemini', apiKey: 'bad-key' },
            localFallback: localSummary(),
          }),
        (error) => error instanceof AiError && error.code === 'AI_AUTH' && /rejected the request/.test(error.message),
      );
    },
  );

  await withFetch(
    () => jsonResponse({ error: { message: 'Rate limit exceeded' } }, 429),
    async () => {
      await assert.rejects(
        () =>
          summarizeWithAI({
            video: VIDEO,
            transcript: TRANSCRIPT,
            length: 'balanced',
            ai: { provider: 'openai', apiKey: 'sk-test' },
            localFallback: localSummary(),
          }),
        (error) => error instanceof AiError && error.code === 'AI_RATE_LIMIT',
      );
    },
  );

  await withFetch(
    () => Promise.reject(new TypeError('fetch failed')),
    async () => {
      await assert.rejects(
        () =>
          summarizeWithAI({
            video: VIDEO,
            transcript: TRANSCRIPT,
            length: 'balanced',
            ai: { provider: 'gemini', apiKey: 'test-key' },
            localFallback: localSummary(),
          }),
        (error) => error instanceof AiError && error.code === 'AI_NETWORK',
      );
    },
  );

  assert.equal(GEMINI_DEFAULT_MODEL, 'gemini-2.5-flash');
});
