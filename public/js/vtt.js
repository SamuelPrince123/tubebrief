/**
 * WebVTT parsing and caption-track selection for browser-side extraction.
 * Pure functions only (no DOM), so they are unit-tested in Node.
 */

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

export function decodeEntities(text) {
  return String(text ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity) => {
    if (entity[0] === '#') {
      const isHex = entity[1]?.toLowerCase() === 'x';
      const codePoint = Number.parseInt(isHex ? entity.slice(2) : entity.slice(1), isHex ? 16 : 10);
      if (!Number.isFinite(codePoint) || codePoint <= 0 || codePoint > 0x10ffff) return match;
      try {
        return String.fromCodePoint(codePoint);
      } catch {
        return match;
      }
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
  });
}

function stripTags(line) {
  return String(line).replace(/<[^>]*>/g, '');
}

function normalizeLine(line) {
  return decodeEntities(stripTags(line))
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Parse "HH:MM:SS.mmm", "MM:SS.mmm" or comma variants into seconds. */
export function parseTimestamp(value) {
  const match = String(value ?? '')
    .trim()
    .match(/^(?:(\d+):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?$/);
  if (!match) return null;
  const hours = match[1] ? Number(match[1]) : 0;
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  const millis = match[4] ? Number(match[4].padEnd(3, '0')) : 0;
  return hours * 3600 + minutes * 60 + seconds + millis / 1000;
}

const TIMING_LINE_RE =
  /^\s*((?:\d+:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?)\s*-->\s*((?:\d+:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?)/;

// Inline cue timestamps like <00:00:19.720> are the hallmark of YouTube's
// rolling auto-generated captions.
const INLINE_TIMESTAMP_RE = /<\d{1,3}:\d{2}(?::\d{2})?[.,]\d{1,3}>/;

/**
 * YouTube's auto-generated VTT rolls two lines: the previous line stays on
 * top while the next line is built below, and a ~10 ms "bridge" cue repeats
 * the finished line. Some exports drop the inline timestamps, so the pattern
 * is also detected from the bridge cues themselves.
 */
function looksLikeRollingCaptions(cues) {
  if (cues.some((cue) => cue.rawLines.some((line) => INLINE_TIMESTAMP_RE.test(line)))) return true;
  let bridges = 0;
  for (let i = 1; i < cues.length; i += 1) {
    const current = cues[i];
    const previous = cues[i - 1];
    const isTiny = current.end - current.start <= 0.05;
    const isSingle = current.normalized.length === 1;
    const repeatsPrevious =
      previous.normalized.length > 0 &&
      current.normalized[0] === previous.normalized[previous.normalized.length - 1];
    if (isTiny && isSingle && repeatsPrevious) bridges += 1;
  }
  return bridges >= 2;
}

/**
 * Parse a WebVTT document into [{ start, duration, text }].
 *
 * Handles both plain manual captions (multi-line cues are joined) and
 * YouTube's rolling auto-generated captions, where each cue repeats the
 * previous line and the genuinely new line is the last one.
 */
export function parseVtt(vttText) {
  const text = String(vttText ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n');
  const blocks = text.split(/\n{2,}/);
  const cues = [];

  for (const block of blocks) {
    const lines = block.split('\n');
    const timingIndex = lines.findIndex((line) => line.includes('-->'));
    if (timingIndex === -1) continue;
    const timing = lines[timingIndex].match(TIMING_LINE_RE);
    if (!timing) continue;
    const start = parseTimestamp(timing[1]);
    const end = parseTimestamp(timing[2]);
    if (start === null || end === null) continue;

    const rawLines = lines
      .slice(timingIndex + 1)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    if (rawLines.length === 0) continue;

    const normalized = rawLines.map(normalizeLine).filter((line) => line.length > 0);
    if (normalized.length === 0) continue;

    cues.push({ start, end, rawLines, normalized });
  }

  const rolling = looksLikeRollingCaptions(cues);
  const segments = [];
  let previousText = '';

  for (const cue of cues) {
    const cueText = rolling ? cue.normalized[cue.normalized.length - 1] : cue.normalized.join(' ');
    if (!cueText || cueText === previousText) continue;
    previousText = cueText;
    segments.push({
      start: Math.max(0, cue.start),
      duration: Math.max(0, cue.end - cue.start),
      text: cueText,
    });
  }

  return segments;
}

/** Normalize Invidious caption entries (snake_case and camelCase both occur). */
export function normalizeCaptionTracks(rawCaptions) {
  if (!Array.isArray(rawCaptions)) return [];
  return rawCaptions
    .map((entry) => {
      const label = String(entry?.label ?? '').trim();
      const languageCode = String(entry?.language_code ?? entry?.languageCode ?? '').trim();
      const url = typeof entry?.url === 'string' ? entry.url : '';
      const isAuto =
        entry?.kind === 'asr' || /auto-generated|\(auto\)|\basr\b/i.test(label);
      return {
        label: label || languageCode || 'Unknown',
        languageCode,
        url,
        isAuto,
      };
    })
    .filter((entry) => entry.label && entry.languageCode);
}

function trackScore(track, preferredLanguage) {
  const code = String(track?.languageCode ?? '').toLowerCase();
  const base = code.split('-')[0];
  let score = 0;

  if (preferredLanguage && preferredLanguage !== 'auto') {
    const wanted = String(preferredLanguage).toLowerCase();
    if (code === wanted) score += 1000;
    else if (base === wanted.split('-')[0]) score += 700;
  }

  // Manual captions beat auto-generated ones; English is the comfortable default.
  if (!track?.isAuto) score += 120;
  if (base === 'en') score += 40;
  if (!track?.isAuto && base === 'en') score += 20;
  return score;
}

/** Pick the best caption track, preferring manual captions and the requested language. */
export function pickCaptionTrack(captions, preferredLanguage = 'auto') {
  if (!Array.isArray(captions) || captions.length === 0) return null;
  const ranked = captions
    .map((track, index) => ({ track, index, score: trackScore(track, preferredLanguage) }))
    .sort((a, b) => b.score - a.score || a.index - b.index);
  return ranked[0].track;
}

/** Build the transcript object the UI and summarizer expect. */
export function buildTranscript(track, segments) {
  const text = segments
    .map((segment) => segment.text)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  const wordCount = (text.match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu) ?? []).length;
  return {
    language: track?.languageCode || 'unknown',
    languageName: track?.label || track?.languageCode || 'Unknown',
    kind: track?.isAuto ? 'auto-generated' : 'manual',
    translated: false,
    segments,
    text,
    wordCount,
    charCount: text.length,
  };
}
