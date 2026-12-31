/**
 * Shared YouTube link helpers. Used by the browser app, the server and tests.
 * No DOM or Node-specific APIs in this file.
 */

export const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'youtube-nocookie.com',
  'youtu.be',
]);

// A URL-ish token: full http(s) URLs or protocol-less YouTube domains.
// Commas are treated as separators so "link1,link2" on one line still works.
const URL_TOKEN_RE =
  /(?:https?:\/\/|(?:www\.|m\.|music\.)?(?:youtube\.com|youtu\.be|youtube-nocookie\.com)\/)[^\s<>"'`,;]+/gi;

const TRAILING_JUNK_RE = /[.!?)\]}'"»”’]+$/;

function isYouTubeHost(hostname) {
  const host = hostname.toLowerCase().replace(/^www\./, '');
  if (YOUTUBE_HOSTS.has(host)) return true;
  return host.endsWith('.youtube.com') || host.endsWith('.youtube-nocookie.com');
}

function parseStartSeconds(value) {
  if (!value) return 0;
  const raw = String(value).trim();
  if (/^\d+$/.test(raw)) return Number(raw);
  const match = raw.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/i);
  if (!match) return 0;
  const [, h = 0, m = 0, s = 0] = match;
  return Number(h) * 3600 + Number(m) * 60 + Number(s);
}

/**
 * Parse one YouTube URL (or bare 11-character video ID).
 * @param {string} input
 * @returns {{ id: string, startSeconds: number } | null}
 */
export function parseVideo(input) {
  const raw = String(input ?? '').trim();
  if (!raw) return null;

  if (VIDEO_ID_RE.test(raw)) {
    return { id: raw, startSeconds: 0 };
  }

  let url;
  try {
    url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }

  if (!/^https?:$/.test(url.protocol)) return null;
  if (!isYouTubeHost(url.hostname)) return null;

  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  let id = null;

  if (host === 'youtu.be') {
    id = url.pathname.split('/').filter(Boolean)[0] ?? null;
  } else {
    const params = url.searchParams;
    const queryId = params.get('v');
    if (queryId && VIDEO_ID_RE.test(queryId)) {
      id = queryId;
    } else {
      const match = url.pathname.match(
        /^\/(?:shorts|embed|live|v|e)\/([A-Za-z0-9_-]{11})(?:\/|$)/,
      );
      if (match) id = match[1];
    }
  }

  if (!id || !VIDEO_ID_RE.test(id)) return null;

  const startSeconds = Math.max(
    0,
    parseStartSeconds(url.searchParams.get('t')) ||
      parseStartSeconds(url.searchParams.get('start')) ||
      parseStartSeconds(url.searchParams.get('time_continue')),
  );

  return { id, startSeconds };
}

/**
 * @param {string} input
 * @returns {string | null} The 11-character video ID, or null.
 */
export function parseVideoId(input) {
  return parseVideo(input)?.id ?? null;
}

/**
 * Find every video link in pasted text.
 *
 * Accepts one link per line, several links per line, bare video IDs on their
 * own line, and messy prose around links. Duplicate videos are removed while
 * keeping the first occurrence.
 *
 * @param {string} text
 * @returns {{
 *   videos: Array<{ id: string, url: string, startSeconds: number }>,
 *   invalid: Array<{ raw: string, reason: string }>,
 *   duplicates: number
 * }}
 */
export function extractLinks(text) {
  const videos = [];
  const invalid = [];
  const seen = new Set();
  let duplicates = 0;

  const addVideo = (parsed) => {
    if (seen.has(parsed.id)) {
      duplicates += 1;
      return;
    }
    seen.add(parsed.id);
    videos.push({
      id: parsed.id,
      url: canonicalWatchUrl(parsed.id, parsed.startSeconds),
      startSeconds: parsed.startSeconds,
    });
  };

  const lines = String(text ?? '').split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    // A line that is just a bare video ID.
    if (VIDEO_ID_RE.test(line)) {
      addVideo({ id: line, startSeconds: 0 });
      continue;
    }

    const tokens = line.match(URL_TOKEN_RE) ?? [];
    if (tokens.length === 0) {
      invalid.push({ raw: truncate(line, 110), reason: 'Not a YouTube link' });
      continue;
    }

    for (const rawToken of tokens) {
      const token = rawToken.replace(TRAILING_JUNK_RE, '');
      const parsed = parseVideo(token);
      if (parsed) {
        addVideo(parsed);
      } else {
        invalid.push({
          raw: truncate(token, 110),
          reason: 'Not a single YouTube video link',
        });
      }
    }
  }

  return { videos, invalid, duplicates };
}

export function canonicalWatchUrl(id, startSeconds = 0) {
  const base = `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`;
  return startSeconds > 0 ? `${base}&t=${Math.floor(startSeconds)}s` : base;
}

export function watchUrlAt(id, seconds = 0) {
  const base = `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`;
  return seconds > 0 ? `${base}&t=${Math.floor(seconds)}s` : base;
}

export function thumbnailUrl(id) {
  return `https://i.ytimg.com/vi/${encodeURIComponent(id)}/hqdefault.jpg`;
}

/**
 * Format seconds as "M:SS" or "H:MM:SS".
 * @param {number} seconds
 */
export function formatTimestamp(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function truncate(value, max) {
  const str = String(value);
  return str.length > max ? `${str.slice(0, max - 1)}…` : str;
}
