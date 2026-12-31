/** Formatting, transcript grouping and export helpers (pure functions, DOM-free). */

import {
  formatTimestamp,
  watchUrlAt,
  thumbnailUrl,
  canonicalWatchUrl,
} from './links.js';
import { summaryToText } from './summarizer.js';

export { formatTimestamp, watchUrlAt, thumbnailUrl, canonicalWatchUrl };

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Merge small caption cues into readable paragraphs with a start timestamp.
 * @param {{start:number, duration?:number, text:string}[]} segments
 * @returns {{start:number, text:string}[]}
 */
export function groupTranscript(segments, { maxChars = 360, maxSeconds = 28 } = {}) {
  const paragraphs = [];
  let buffer = [];
  let bufferStart = null;
  let bufferChars = 0;

  const flush = () => {
    if (!buffer.length) return;
    paragraphs.push({ start: bufferStart ?? 0, text: buffer.join(' ').replace(/\s+/g, ' ').trim() });
    buffer = [];
    bufferStart = null;
    bufferChars = 0;
  };

  const SENTENCE_END_RE = /[.!?…。！？:;]["'”’)\]]*$/;

  for (const segment of Array.isArray(segments) ? segments : []) {
    const text = String(segment?.text ?? '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const start = Math.max(0, Number(segment.start) || 0);
    const duration = Math.max(0, Number(segment.duration) || 0);

    if (buffer.length) {
      const nextChars = bufferChars + text.length;
      const nextElapsed = start + duration - bufferStart;
      const over = nextChars > maxChars || nextElapsed > maxSeconds;
      // Break only where the previous cue ends a sentence so paragraphs rarely
      // start mid-sentence. Captions without punctuation fall back to a hard cap.
      const atSentenceEnd = SENTENCE_END_RE.test(buffer[buffer.length - 1]);
      const farOver = nextChars > maxChars * 1.6 || nextElapsed > maxSeconds * 1.6;
      if (over && (atSentenceEnd || farOver)) flush();
    }

    if (bufferStart === null) bufferStart = start;
    buffer.push(text);
    bufferChars += text.length + 1;
  }
  flush();
  return paragraphs;
}

export function formatViews(views) {
  const n = Number(views);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(n >= 10_000_000_000 ? 0 : 1).replace(/\.0$/, '')}B views`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1).replace(/\.0$/, '')}M views`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1).replace(/\.0$/, '')}K views`;
  return `${n} views`;
}

export function formatNumber(value) {
  return Number(value || 0).toLocaleString('en-US');
}

export function languageLabel(code) {
  if (!code || code === 'unknown') return '';
  try {
    const names = new Intl.DisplayNames(['en'], { type: 'language' });
    const name = names.of(code);
    return name && name.toLowerCase() !== String(code).toLowerCase() ? name : String(code).toUpperCase();
  } catch {
    return String(code).toUpperCase();
  }
}

export function slugify(value, fallback = 'video') {
  const slug = String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
  return slug || fallback;
}

export function transcriptPlainText(job) {
  const transcript = job?.result?.transcript;
  if (!transcript) return '';
  return String(transcript.text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

function summaryBlock(job, headingLevel = 2) {
  const h = '#'.repeat(Math.min(6, Math.max(1, headingLevel)));
  const { video, transcript } = job.result;
  const summary = job.summary;
  const lines = [];

  lines.push(`**Channel:** ${video.author}`);
  lines.push(`**Video:** ${canonicalWatchUrl(video.id)}`);
  if (video.lengthSeconds) lines.push(`**Duration:** ${formatTimestamp(video.lengthSeconds)}`);
  if (transcript?.language) {
    lines.push(
      `**Transcript:** ${transcript.language.toUpperCase()} · ${transcript.kind === 'auto-generated' ? 'auto-generated captions' : 'manual captions'}`,
    );
  }
  const engineLabel =
    summary.engine === 'ai'
      ? `AI summary${summary.model ? ` (${summary.model})` : ''}`
      : 'Local extractive summary';
  lines.push(`**Summary engine:** ${engineLabel}`);
  if (summary.stats?.wordCount) lines.push(`**Word count:** ${formatNumber(summary.stats.wordCount)}`);
  lines.push('');

  if (summary.tldr) {
    lines.push(`${h} TL;DR`, '', summary.tldr, '');
  }
  if (summary.keyPoints?.length) {
    lines.push(`${h} Key points`, '');
    for (const point of summary.keyPoints) lines.push(`- ${point}`);
    lines.push('');
  }
  if (summary.actionItems?.length) {
    lines.push(`${h} Action items`, '');
    for (const item of summary.actionItems) lines.push(`- ${item}`);
    lines.push('');
  }
  if (summary.audience) {
    lines.push(`${h} Who it is for`, '', summary.audience, '');
  }
  if (summary.chapters?.length) {
    lines.push(`${h} Outline`, '');
    for (const chapter of summary.chapters) {
      const title = chapter.title || 'Section';
      lines.push(`- **${formatTimestamp(chapter.start)} — ${title}**${chapter.summary ? `: ${chapter.summary}` : ''}`);
    }
    lines.push('');
  }
  if (summary.keywords?.length) {
    lines.push(`${h} Keywords`, '', summary.keywords.map((word) => `\`${word}\``).join(' · '), '');
  }
  return lines.join('\n').trim();
}

/** Summary-only text for the per-card copy button. */
export function buildSummaryText(job) {
  const { video } = job.result;
  return [`# ${video.title}`, '', summaryBlock(job, 2)].join('\n').trim();
}

/** Full brief (summary + complete script) for one video. */
export function buildBriefMarkdown(job) {
  const { video } = job.result;
  const lines = [`# ${video.title}`, '', summaryBlock(job, 2), '', '---', '', '## Full script', ''];
  const paragraphs = groupTranscript(job.result.transcript.segments);
  for (const paragraph of paragraphs) {
    lines.push(`**${formatTimestamp(paragraph.start)}** — ${paragraph.text}`, '');
  }
  lines.push(
    `---`,
    '',
    `*Transcript source: YouTube captions. [Watch on YouTube](${canonicalWatchUrl(video.id)}). Generated with TubeBrief.*`,
    '',
  );
  return lines.join('\n').trim();
}

/** One Markdown document containing every successful brief in the batch. */
export function buildBatchMarkdown(jobs) {
  const done = jobs.filter((job) => job.status === 'done');
  const failed = jobs.filter((job) => job.status === 'error');
  const lines = [
    '# TubeBrief export',
    '',
    `Generated ${new Date().toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })} · ${done.length} brief${done.length === 1 ? '' : 's'}`,
    '',
  ];
  done.forEach((job, index) => {
    lines.push(`## ${index + 1}. ${job.result.video.title}`, '');
    if (job.warning) lines.push(`> Note: ${job.warning}`, '');
    lines.push(summaryBlock(job, 3), '', '### Full script', '');
    for (const paragraph of groupTranscript(job.result.transcript.segments)) {
      lines.push(`**${formatTimestamp(paragraph.start)}** — ${paragraph.text}`, '');
    }
    lines.push('---', '');
  });
  if (failed.length) {
    lines.push('## Links that could not be analyzed', '');
    for (const job of failed) {
      lines.push(`- ${job.url} — ${job.error?.message || 'Unknown error'}`);
    }
    lines.push('');
  }
  return lines.join('\n').trim();
}

/** Structured JSON export for the whole batch. */
export function buildBatchJson(jobs) {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      generator: 'TubeBrief',
      results: jobs.map((job) => {
        if (job.status === 'done') {
          const { video, transcript } = job.result;
          return {
            url: job.url,
            status: 'done',
            video,
            transcript,
            summary: job.summary,
            warning: job.warning || null,
          };
        }
        return {
          url: job.url,
          status: job.status,
          error: job.error ? { code: job.error.code, message: job.error.message } : null,
        };
      }),
    },
    null,
    2,
  );
}

/** Copy-friendly plain text of all summaries (no transcripts). */
export function buildAllSummariesText(jobs) {
  return jobs
    .filter((job) => job.status === 'done')
    .map((job, index) => {
      const { video } = job.result;
      const heading = `${index + 1}. ${video.title} — ${video.author}`;
      return `${heading}\n${'='.repeat(Math.min(72, heading.length))}\n${canonicalWatchUrl(video.id)}\n\n${summaryToText(job.summary)}`;
    })
    .join('\n\n\n');
}
