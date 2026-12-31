import test from 'node:test';
import assert from 'node:assert/strict';
import {
  escapeHtml,
  groupTranscript,
  formatViews,
  slugify,
  languageLabel,
  transcriptPlainText,
  buildSummaryText,
  buildBriefMarkdown,
  buildBatchMarkdown,
  buildBatchJson,
  buildAllSummariesText,
} from '../public/js/format.js';
import { summarizeTranscript } from '../public/js/summarizer.js';

const SEGMENTS = [
  { start: 0, duration: 4, text: 'A neural network is a function that maps inputs to outputs.' },
  { start: 4, duration: 5, text: 'Each layer contains neurons with activations and weights.' },
  { start: 12, duration: 4, text: 'The weights decide how strongly signals travel between neurons.' },
  { start: 40, duration: 4, text: 'Training lowers a loss function with gradient descent.' },
  { start: 44, duration: 4, text: 'Backpropagation computes the gradient for every weight.' },
  { start: 52, duration: 4, text: 'A learning rate controls how large each update is.' },
  { start: 90, duration: 4, text: 'Deeper layers learn more abstract features from the data.' },
  { start: 94, duration: 4, text: 'That is why neural networks are powerful function approximators.' },
  { start: 102, duration: 4, text: 'With enough labeled examples the network improves its predictions.' },
];

function makeJob(overrides = {}) {
  const video = {
    id: 'aircAruvnKk',
    title: 'But what is a neural network?',
    author: '3Blue1Brown',
    thumbnail: '',
    lengthSeconds: 1120,
    viewCount: 17000000,
    ...overrides.video,
  };
  const transcript = {
    language: 'en',
    languageName: 'English',
    kind: 'manual',
    translated: false,
    segments: SEGMENTS,
    text: SEGMENTS.map((s) => s.text).join(' '),
    wordCount: 52,
    charCount: 312,
  };
  const summary = summarizeTranscript({
    segments: SEGMENTS,
    text: transcript.text,
    title: video.title,
    duration: video.lengthSeconds,
    length: 'balanced',
  });
  return {
    id: 'job-1',
    url: `https://www.youtube.com/watch?v=${video.id}`,
    videoId: video.id,
    status: 'done',
    result: { video, transcript },
    summary,
    warning: '',
    ...overrides,
  };
}

test('escapeHtml neutralizes markup characters', () => {
  assert.equal(escapeHtml(`<img src=x onerror="alert('x')">&`), '&lt;img src=x onerror=&quot;alert(&#39;x&#39;)&quot;&gt;&amp;');
  assert.equal(escapeHtml(null), '');
  assert.equal(escapeHtml(42), '42');
});

test('groupTranscript merges nearby cues and respects time and size limits', () => {
  const groups = groupTranscript(SEGMENTS, { maxChars: 360, maxSeconds: 28 });
  assert.equal(groups.length, 3);
  assert.equal(groups[0].start, 0);
  assert.match(groups[0].text, /maps inputs to outputs/);
  assert.equal(groups[1].start, 40);
  assert.equal(groups[2].start, 90);
  assert.equal(groupTranscript([]).length, 0);
});

test('formatViews abbreviates large counts', () => {
  assert.equal(formatViews(999), '999 views');
  assert.equal(formatViews(1500), '1.5K views');
  assert.equal(formatViews(17000000), '17M views');
  assert.equal(formatViews(1200000000), '1.2B views');
  assert.equal(formatViews(0), '');
  assert.equal(formatViews(undefined), '');
});

test('slugify makes safe file names', () => {
  assert.equal(slugify('But what is a neural network? | Deep learning chapter 1'), 'but-what-is-a-neural-network-deep-learning-chapter-1');
  assert.equal(slugify('   ???   '), 'video');
  assert.equal(slugify('Café — Überblick!'), 'cafe-uberblick');
});

test('languageLabel returns readable names', () => {
  assert.equal(languageLabel('en'), 'English');
  assert.equal(languageLabel('unknown'), '');
  assert.equal(languageLabel(''), '');
});

test('transcriptPlainText collapses whitespace', () => {
  const job = makeJob();
  assert.equal(transcriptPlainText(job), SEGMENTS.map((s) => s.text).join(' '));
});

test('single-brief exports contain summary and full timestamped script', () => {
  const job = makeJob();
  const summaryText = buildSummaryText(job);
  assert.match(summaryText, /^# But what is a neural network\?/);
  assert.match(summaryText, /## TL;DR/);
  assert.match(summaryText, /## Key points/);
  assert.match(summaryText, /## Outline/);
  assert.match(summaryText, /https:\/\/www\.youtube\.com\/watch\?v=aircAruvnKk/);
  assert.doesNotMatch(summaryText, /Full script/);

  const brief = buildBriefMarkdown(job);
  assert.match(brief, /## Full script/);
  assert.match(brief, /\*\*0:00\*\* — A neural network/);
  assert.match(brief, /\*\*0:40\*\* — Training lowers/);
  assert.doesNotMatch(brief, /\*\*0:44\*\* — Backpropagation/, 'cues within 28s should share a paragraph');
});

test('batch exports cover done and failed jobs', () => {
  const jobs = [
    makeJob(),
    {
      id: 'job-2',
      url: 'https://youtu.be/aaaaaaaaaaa',
      videoId: 'aaaaaaaaaaa',
      status: 'error',
      result: null,
      summary: null,
      error: { code: 'VIDEO_UNAVAILABLE', message: 'This video is unavailable.' },
    },
  ];

  const allText = buildAllSummariesText(jobs);
  assert.match(allText, /^1\. But what is a neural network\? — 3Blue1Brown/);
  assert.match(allText, /TL;DR/);
  assert.doesNotMatch(allText, /aaaaaaaaaaa/);

  const markdown = buildBatchMarkdown(jobs);
  assert.match(markdown, /# TubeBrief export/);
  assert.match(markdown, /## 1\. But what is a neural network\?/);
  assert.match(markdown, /### Full script/);
  assert.match(markdown, /Links that could not be analyzed/);
  assert.match(markdown, /This video is unavailable\./);

  const parsed = JSON.parse(buildBatchJson(jobs));
  assert.equal(parsed.generator, 'TubeBrief');
  assert.equal(parsed.results.length, 2);
  assert.equal(parsed.results[0].status, 'done');
  assert.equal(parsed.results[0].video.id, 'aircAruvnKk');
  assert.equal(parsed.results[1].status, 'error');
  assert.equal(parsed.results[1].error.code, 'VIDEO_UNAVAILABLE');
  assert.ok(parsed.results[1].error.message);
});

test('AI-style summaries export extra fields when present', () => {
  const job = makeJob();
  job.summary = {
    ...job.summary,
    engine: 'ai',
    model: 'Gemini · gemini-2.5-flash',
    actionItems: ['Try the interactive visualisation linked in the description.'],
    audience: 'Curious beginners who want intuition before the maths.',
  };
  job.warning = 'AI summary failed, so the local summary is shown instead.';

  const text = buildSummaryText(job);
  assert.match(text, /AI summary \(Gemini · gemini-2\.5-flash\)/);
  assert.match(text, /## Action items/);
  assert.match(text, /Curious beginners/);

  const markdown = buildBatchMarkdown([job]);
  assert.match(markdown, /> Note: AI summary failed/);
  assert.match(markdown, /### Action items/);
  assert.match(markdown, /### Who it is for/);
});
