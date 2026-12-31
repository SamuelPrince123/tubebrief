/**
 * Optional AI-powered (abstractive) summary layer.
 * The API key is typed by the user in Settings and is sent directly from their
 * browser to the provider they choose. It never passes through our server.
 */

import { formatTimestamp } from './links.js';

export class AiError extends Error {
  constructor(message, code = 'AI_ERROR') {
    super(message);
    this.name = 'AiError';
    this.code = code;
  }
}

const MAX_TRANSCRIPT_CHARS = 90_000;
const REQUEST_TIMEOUT_MS = 90_000;

export const GEMINI_DEFAULT_MODEL = 'gemini-2.5-flash';
export const OPENAI_DEFAULT_MODEL = 'gpt-4o-mini';
export const OPENAI_DEFAULT_BASE_URL = 'https://api.openai.com/v1';

/**
 * Build a compact timestamped transcript for the model. New lines are added
 * roughly every 45 words so the model can cite sensible start times.
 */
export function buildTimestampedTranscript(segments, maxChars = MAX_TRANSCRIPT_CHARS) {
  const lines = [];
  let buffer = [];
  let bufferStart = null;
  let bufferWords = 0;
  let truncated = false;

  const flush = () => {
    if (!buffer.length) return;
    lines.push(`[${formatTimestamp(bufferStart ?? 0)}] ${buffer.join(' ')}`);
    buffer = [];
    bufferStart = null;
    bufferWords = 0;
  };

  for (const segment of Array.isArray(segments) ? segments : []) {
    const text = String(segment?.text ?? '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    if (bufferStart === null) bufferStart = Math.max(0, Number(segment.start) || 0);
    buffer.push(text);
    bufferWords += text.split(/\s+/).length;
    if (bufferWords >= 45) flush();
  }
  flush();

  let text = lines.join('\n');
  if (text.length > maxChars) {
    const cut = text.lastIndexOf('\n', maxChars);
    text = text.slice(0, cut > maxChars * 0.7 ? cut : maxChars);
    truncated = true;
  }
  return { text, truncated, chars: text.length };
}

function lengthBrief(length) {
  if (length === 'concise') {
    return {
      label: 'concise',
      tldr: '1–2 sentences',
      points: '3–4',
      chapters: '3–5',
      actions: '0–3 (only if the video gives practical advice)',
    };
  }
  if (length === 'detailed') {
    return {
      label: 'detailed',
      tldr: '3–4 sentences',
      points: '7–9',
      chapters: '5–8',
      actions: '3–6',
    };
  }
  return {
    label: 'balanced',
    tldr: '2–3 sentences',
    points: '5–6',
    chapters: '4–6',
    actions: '2–5 (only if the video gives practical advice)',
  };
}

const RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    tldr: { type: 'STRING' },
    keyPoints: { type: 'ARRAY', items: { type: 'STRING' } },
    actionItems: { type: 'ARRAY', items: { type: 'STRING' } },
    audience: { type: 'STRING' },
    chapters: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          start: { type: 'NUMBER' },
          title: { type: 'STRING' },
          summary: { type: 'STRING' },
        },
        required: ['start', 'title', 'summary'],
      },
    },
    keywords: { type: 'ARRAY', items: { type: 'STRING' } },
  },
  required: ['tldr', 'keyPoints', 'chapters', 'keywords'],
};

function buildPrompts({ video, transcript, transcriptText, truncated, length }) {
  const brief = lengthBrief(length);
  const system = [
    'You are an expert video analyst and note-maker.',
    'Turn the provided YouTube transcript into accurate, specific, useful notes.',
    'Rules:',
    '- Use ONLY facts stated in the transcript. Never invent names, numbers, examples, or claims.',
    '- If the transcript is in another language, write the notes in English.',
    '- Write every bullet as a complete, information-dense sentence or two. No vague teasers like "This video talks about..." and no filler.',
    '- The TL;DR should explain the core message or story in plain language.',
    '- Key points should cover the main ideas in a logical order.',
    '- Chapters must be chronological. "start" is an integer number of seconds taken from the [mm:ss] markers in the transcript (0 is valid).',
    '- actionItems: practical steps a viewer could do. Use an empty array if the video is not instructional.',
    '- audience: one short phrase describing who benefits most from this video.',
    '- keywords: 6–10 short topic tags, lowercase, no hashtags, no duplicates.',
    '- Return ONLY valid JSON. Do not wrap it in Markdown fences.',
  ].join('\n');

  const user = [
    `Video title: ${video.title}`,
    `Channel: ${video.author}`,
    `Duration: ${video.lengthSeconds ? formatTimestamp(video.lengthSeconds) : 'unknown'}`,
    `Requested depth: ${brief.label}`,
    '',
    `Length guide: TL;DR ${brief.tldr}; ${brief.points} key points; ${brief.chapters} chapters; ${brief.actions} action items; 6–10 keywords.`,
    truncated ? 'Note: the transcript below was cut after ~90,000 characters because the video is very long. Summarize what is present and do not guess what follows.' : '',
    '',
    'Return a JSON object with exactly these keys:',
    '{',
    '  "tldr": string,',
    '  "keyPoints": string[],',
    '  "actionItems": string[],',
    '  "audience": string,',
    '  "chapters": [{ "start": number, "title": string, "summary": string }],',
    '  "keywords": string[]',
    '}',
    '',
    'Transcript (each line starts with its timestamp):',
    transcriptText,
  ]
    .filter((line) => line !== '')
    .join('\n');

  void transcript;
  return { system, user };
}

function extractJsonObject(text) {
  let cleaned = String(text ?? '').trim();
  const fence = cleaned.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fence) cleaned = fence[1].trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const first = cleaned.indexOf('{');
    const last = cleaned.lastIndexOf('}');
    if (first !== -1 && last > first) {
      return JSON.parse(cleaned.slice(first, last + 1));
    }
    throw new Error('Model did not return JSON');
  }
}

function providerErrorMessage(data, fallback) {
  const raw = data?.error?.message || data?.message || '';
  const message = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
  return message ? `${fallback} (${message.slice(0, 180)})` : fallback;
}

function withRequestTimeout(signal) {
  const controller = new AbortController();
  let timedOut = false;
  const onAbort = () => controller.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) controller.abort(signal.reason);
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, REQUEST_TIMEOUT_MS);
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    },
  };
}

async function callGemini({ system, user, ai, signal }) {
  const model = String(ai.geminiModel || GEMINI_DEFAULT_MODEL)
    .trim()
    .replace(/^models\//, '');
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  const request = withRequestTimeout(signal);
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': ai.apiKey,
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: user }] }],
        generationConfig: {
          temperature: 0.2,
          responseMimeType: 'application/json',
          responseSchema: RESPONSE_SCHEMA,
        },
      }),
      signal: request.signal,
    });

    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }

    if (!response.ok) {
      if (response.status === 400 || response.status === 401 || response.status === 403) {
        throw new AiError(providerErrorMessage(data, 'Gemini rejected the request. Check your API key and model name.'), 'AI_AUTH');
      }
      if (response.status === 429) {
        throw new AiError('Gemini rate limit or free-tier quota reached. Wait a moment or switch to the local summary.', 'AI_RATE_LIMIT');
      }
      throw new AiError(providerErrorMessage(data, `Gemini returned an error (HTTP ${response.status}).`), 'AI_HTTP');
    }

    const parts = data?.candidates?.[0]?.content?.parts ?? [];
    const text = parts
      .filter((part) => !part.thought)
      .map((part) => part.text ?? '')
      .join('');
    if (!text.trim()) throw new AiError('Gemini returned an empty summary.', 'AI_EMPTY');
    return { raw: extractJsonObject(text), model: `Gemini · ${model}` };
  } catch (error) {
    if (error instanceof AiError) throw error;
    if (request.timedOut()) throw new AiError('The AI request timed out after 90 seconds.', 'AI_TIMEOUT');
    if (error?.name === 'AbortError') throw error;
    throw new AiError(
      'Could not reach Google Gemini from the browser. Check your internet connection and API key, then try again.',
      'AI_NETWORK',
    );
  } finally {
    request.cleanup();
  }
}

function openAiUrl(baseUrl) {
  const base = String(baseUrl || OPENAI_DEFAULT_BASE_URL).trim().replace(/\/+$/, '');
  return /\/chat\/completions$/i.test(base) ? base : `${base}/chat/completions`;
}

async function callOpenAiCompatible({ system, user, ai, signal }) {
  const model = String(ai.openaiModel || OPENAI_DEFAULT_MODEL).trim();
  const url = openAiUrl(ai.openaiBaseUrl);
  const request = withRequestTimeout(signal);

  const makeBody = (withJsonMode) => ({
    model,
    temperature: 0.2,
    ...(withJsonMode ? { response_format: { type: 'json_object' } } : {}),
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
  });

  try {
    let response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ai.apiKey}`,
      },
      body: JSON.stringify(makeBody(true)),
      signal: request.signal,
    });

    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }

    // Some OpenAI-compatible servers do not support response_format. Retry once without it.
    if (!response.ok && response.status === 400) {
      const detail = JSON.stringify(data ?? '').toLowerCase();
      if (detail.includes('response_format') || detail.includes('json_object') || detail.includes('json mode')) {
        response = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${ai.apiKey}`,
          },
          body: JSON.stringify(makeBody(false)),
          signal: request.signal,
        });
        try {
          data = await response.json();
        } catch {
          data = null;
        }
      }
    }

    if (!response.ok) {
      if (response.status === 400 || response.status === 401 || response.status === 403) {
        throw new AiError(
          providerErrorMessage(data, 'The AI provider rejected the request. Check your API key, base URL and model name.'),
          'AI_AUTH',
        );
      }
      if (response.status === 429) {
        throw new AiError('The AI provider rate limit or quota was reached. Wait a moment or switch to the local summary.', 'AI_RATE_LIMIT');
      }
      throw new AiError(providerErrorMessage(data, `The AI provider returned an error (HTTP ${response.status}).`), 'AI_HTTP');
    }

    const text = data?.choices?.[0]?.message?.content ?? '';
    if (typeof text !== 'string' || !text.trim()) {
      throw new AiError('The AI provider returned an empty summary.', 'AI_EMPTY');
    }
    return { raw: extractJsonObject(text), model };
  } catch (error) {
    if (error instanceof AiError) throw error;
    if (request.timedOut()) throw new AiError('The AI request timed out after 90 seconds.', 'AI_TIMEOUT');
    if (error?.name === 'AbortError') throw error;
    throw new AiError(
      'Could not reach the AI provider from the browser. Check the base URL, your connection, and whether the provider allows browser (CORS) requests.',
      'AI_NETWORK',
    );
  } finally {
    request.cleanup();
  }
}

function cleanString(value, maxLength = 1200) {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

function cleanStringList(value, maxItems, maxLength = 500) {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => cleanString(item, maxLength))
    .filter(Boolean)
    .slice(0, maxItems);
}

/**
 * Normalize whatever the model returned and fill any missing field from the
 * local summary so the UI always receives a complete object.
 */
export function sanitizeAiSummary(raw, localFallback, { model, provider, durationSeconds = 0 }) {
  const data = raw && typeof raw === 'object' ? raw : {};

  const keyPoints = cleanStringList(data.keyPoints, 10, 420);
  const rawChapters = Array.isArray(data.chapters) ? data.chapters.slice(0, 10) : [];
  const chapters = rawChapters
    .map((chapter) => {
      if (!chapter || typeof chapter !== 'object') return null;
      const title = cleanString(chapter.title, 110);
      const summary = cleanString(chapter.summary, 600);
      let start = Number(chapter.start);
      if (!Number.isFinite(start) || start < 0) start = 0;
      if (durationSeconds > 0) start = Math.min(start, durationSeconds);
      if (!title && !summary) return null;
      return { start: Math.floor(start), title: title || 'Section', summary };
    })
    .filter(Boolean)
    .sort((a, b) => a.start - b.start);

  const tldr = cleanString(data.tldr, 1400);

  return {
    engine: 'ai',
    model: model || 'AI',
    provider: provider || 'ai',
    tldr: tldr || localFallback.tldr,
    keyPoints: keyPoints.length ? keyPoints : localFallback.keyPoints,
    actionItems: cleanStringList(data.actionItems, 6, 360),
    audience: cleanString(data.audience, 180),
    chapters: chapters.length ? chapters : localFallback.chapters,
    keywords: cleanStringList(data.keywords, 12, 60).length
      ? cleanStringList(data.keywords, 12, 60)
      : localFallback.keywords,
  };
}

/**
 * Ask the configured AI provider for an abstractive summary.
 *
 * @param {object} input
 * @param {{title:string, author:string, lengthSeconds:number}} input.video
 * @param {{segments:Array<{start:number,text:string}>}} input.transcript
 * @param {'concise'|'balanced'|'detailed'} input.length
 * @param {{provider:string, apiKey:string, geminiModel?:string, openaiModel?:string, openaiBaseUrl?:string}} input.ai
 * @param {AbortSignal} [input.signal]
 * @param {object} input.localFallback Local summary used to fill gaps.
 */
export async function summarizeWithAI({ video, transcript, length, ai, signal, localFallback }) {
  if (!ai?.apiKey) throw new AiError('Add an API key in Settings to use AI summaries.', 'AI_NO_KEY');
  const { text, truncated } = buildTimestampedTranscript(transcript.segments);
  const { system, user } = buildPrompts({
    video,
    transcript,
    transcriptText: text,
    truncated,
    length,
  });

  let result;
  if (ai.provider === 'openai') {
    result = await callOpenAiCompatible({ system, user, ai, signal });
  } else {
    result = await callGemini({ system, user, ai, signal });
  }

  return sanitizeAiSummary(result.raw, localFallback, {
    model: result.model,
    provider: ai.provider,
    durationSeconds: Number(video.lengthSeconds) || 0,
  });
}
