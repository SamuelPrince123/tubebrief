import test from 'node:test';
import assert from 'node:assert/strict';
import {
  summarizeTranscript,
  buildSentences,
  summaryToText,
  formatClock,
} from '../public/js/summarizer.js';

const SCRIPT = [
  'Welcome back to the channel, today we are talking about how neural networks learn.',
  'A neural network is a function that takes an input and produces an output.',
  'Each neuron in the network holds a number called an activation.',
  'The weights on the connections between neurons decide how strongly one neuron affects another.',
  'When the network sees an image, the first layer detects simple edges and patterns.',
  'Deeper layers combine those patterns into more abstract features like faces or objects.',
  'The output layer produces a score for each possible category.',
  'Training starts by measuring the error between the predicted output and the correct label.',
  'A loss function turns that error into a single number that the network wants to reduce.',
  'Gradient descent then adjusts every weight a little bit in the direction that lowers the loss.',
  'The gradient is computed with backpropagation, which applies the chain rule from the output back to the input.',
  'Learning rate controls how big each weight update is, and a rate that is too large can make training unstable.',
  'With enough labeled examples and careful tuning, the network gradually improves its predictions.',
  'This is why neural networks are powerful: they learn the features themselves instead of relying on handcrafted rules.',
  'Thanks for watching, and don\'t forget to subscribe for more videos like this one.',
  '[Music]',
];

const SEGMENTS = SCRIPT.map((text, index) => ({
  start: index * 12.5,
  duration: 10,
  text,
}));

test('balanced summary returns every section and reasonable counts', () => {
  const summary = summarizeTranscript({
    segments: SEGMENTS,
    text: SCRIPT.join(' '),
    title: 'How neural networks learn',
    duration: 200,
    length: 'balanced',
  });

  assert.equal(summary.engine, 'local');
  assert.ok(summary.tldr.length > 20);
  assert.ok(summary.keyPoints.length >= 3 && summary.keyPoints.length <= 6, `got ${summary.keyPoints.length}`);
  assert.ok(summary.chapters.length >= 2 && summary.chapters.length <= 5, `got ${summary.chapters.length}`);
  assert.ok(summary.keywords.length >= 5);
  assert.ok(summary.stats.wordCount > 100);
  assert.equal(summary.stats.durationSeconds, 200);
  assert.ok(summary.stats.speakingWpm > 0);
});

test('summary length setting changes the number of key points', () => {
  const base = { segments: SEGMENTS, title: 'How neural networks learn', duration: 200 };
  const concise = summarizeTranscript({ ...base, length: 'concise' });
  const balanced = summarizeTranscript({ ...base, length: 'balanced' });
  const detailed = summarizeTranscript({ ...base, length: 'detailed' });

  assert.ok(concise.keyPoints.length <= balanced.keyPoints.length);
  assert.ok(balanced.keyPoints.length <= detailed.keyPoints.length);
  assert.ok(detailed.keyPoints.length > concise.keyPoints.length);
});

test('keywords drop numbers, merge word forms and include phrases', () => {
  const summary = summarizeTranscript({
    segments: SEGMENTS,
    title: 'How neural networks learn',
    duration: 200,
    length: 'detailed',
  });
  for (const keyword of summary.keywords) {
    assert.equal(typeof keyword, 'string');
    assert.doesNotMatch(keyword, /^\d+$/);
    assert.doesNotMatch(keyword, /undefined|null/);
  }
  const joined = summary.keywords.join(' | ').toLowerCase();
  assert.match(joined, /neural network/);
  assert.ok(summary.keywords.some((k) => /weight|neuron|gradient|training/.test(k)));
});

test('chapters are chronological with sensible timestamps and labels', () => {
  const summary = summarizeTranscript({ segments: SEGMENTS, title: 'How neural networks learn', duration: 200 });
  assert.ok(summary.chapters.length >= 2);
  let previous = -1;
  for (const chapter of summary.chapters) {
    assert.ok(chapter.start >= previous);
    previous = chapter.start;
    assert.ok(chapter.title.length > 0);
    assert.ok(chapter.summary.length > 10);
    assert.doesNotMatch(chapter.title, /undefined/);
  }
});

test('noise tags, greetings and sponsor reads do not dominate', () => {
  const noisy = summarizeTranscript({
    segments: [
      { start: 0, duration: 2, text: '[Music]' },
      { start: 2, duration: 4, text: '♪♪♪' },
      ...SEGMENTS,
    ],
    title: 'How neural networks learn',
    duration: 200,
  });
  assert.doesNotMatch(noisy.tldr, /\[Music\]|♪|subscribe/i);
  assert.ok(noisy.keyPoints.every((point) => !/subscribe/i.test(point)));
  assert.doesNotMatch(noisy.tldr, /welcome back to the channel/i);
});

test('plain text without segments still summarizes', () => {
  const summary = summarizeTranscript({
    text: SCRIPT.filter((line) => !line.startsWith('[')).join(' '),
    title: 'How neural networks learn',
    duration: 200,
  });
  assert.ok(summary.tldr.length > 20);
  assert.ok(summary.keyPoints.length >= 3);
});

test('very short and empty transcripts are handled safely', () => {
  const empty = summarizeTranscript({ segments: [], text: '' });
  assert.equal(empty.keyPoints.length, 0);
  assert.equal(empty.stats.wordCount, 0);
  assert.match(empty.tldr, /No transcript text/i);

  const tiny = summarizeTranscript({
    segments: [
      { start: 0, duration: 2, text: 'Me at the zoo.' },
      { start: 2, duration: 3, text: 'The elephants have really long trunks.' },
      { start: 6, duration: 2, text: 'That is cool.' },
    ],
    title: 'Me at the zoo',
    duration: 8,
  });
  assert.ok(tiny.tldr.length > 0);
  assert.ok(tiny.keyPoints.length >= 1);
});

test('buildSentences splits and timestamps speech from segments', () => {
  const sentences = buildSentences(
    [
      { start: 0, duration: 2, text: 'This is the first sentence.' },
      { start: 2, duration: 2, text: 'This is the second one, which is a bit longer.' },
      { start: 10, duration: 2, text: 'And a third sentence after a pause.' },
    ],
    '',
    0,
  );
  assert.equal(sentences.length, 3);
  assert.equal(sentences[0].start, 0);
  assert.equal(sentences[2].start, 10);
});

test('summaryToText outputs readable text and formatClock handles hours', () => {
  const summary = summarizeTranscript({ segments: SEGMENTS, title: 'How neural networks learn', duration: 200 });
  const text = summaryToText(summary);
  assert.match(text, /TL;DR/);
  assert.match(text, /Key points/);
  assert.match(text, /Outline/);
  assert.match(text, /Keywords:/);
  assert.equal(formatClock(65), '1:05');
  assert.equal(formatClock(3661), '1:01:01');
});
