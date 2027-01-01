/**
 * Browser-side client for transcript extraction.
 *
 * Order of attempts:
 *   1. Public transcript mirrors directly from this browser (residential IP,
 *      works on static hosts such as GitHub Pages and on Render).
 *   2. The TubeBrief server's /api/transcript endpoint, when a backend is
 *      reachable (local `npm start`, Render, or a custom API base in Settings).
 *
 * Add ?extract=server to the page URL to try the backend first, or
 * ?extract=browser to use only mirrors.
 */

import { extractInBrowser } from './browser-extract.js';
import { ApiError } from './errors.js';
import { parseVideo } from './links.js';

export { ApiError };

const API_BASE_STORAGE_KEY = 'tubebrief.v1.apiBase';
const EXTRACT_MODE_KEY = 'tubebrief.v1.extractMode';

// Errors that describe the video itself, not a blocked/unreachable route.
const DEFINITIVE_CODES = new Set([
  'INVALID_URL',
  'VIDEO_UNAVAILABLE',
  'PRIVATE_VIDEO',
  'AGE_RESTRICTED',
  'LIVE_STREAM',
  'NO_CAPTIONS',
]);

/** Resolve the backend base URL: query ?api=..., then saved setting, then same origin. */
export function resolveApiBase() {
  try {
    const fromQuery = new URLSearchParams(window.location.search).get('api');
    if (fromQuery) return sanitizeBase(fromQuery);
  } catch {
    /* ignore */
  }
  try {
    const saved = window.localStorage.getItem(API_BASE_STORAGE_KEY);
    if (saved) return sanitizeBase(saved);
  } catch {
    /* ignore */
  }
  const configured = typeof window.TUBEBRIEF_API_BASE === 'string' ? window.TUBEBRIEF_API_BASE : '';
  return sanitizeBase(configured);
}

export function getSavedApiBase() {
  try {
    return window.localStorage.getItem(API_BASE_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

export function saveApiBase(value) {
  const cleaned = sanitizeBase(value);
  try {
    if (cleaned) window.localStorage.setItem(API_BASE_STORAGE_KEY, cleaned);
    else window.localStorage.removeItem(API_BASE_STORAGE_KEY);
  } catch {
    /* storage may be unavailable in private mode */
  }
  return cleaned;
}

export function sanitizeBase(value) {
  return String(value ?? '').trim().replace(/\/+$/, '');
}

/** 'auto' (mirrors, then server), 'browser' (mirrors only) or 'server' (backend first). */
function resolveExtractMode() {
  try {
    const fromQuery = new URLSearchParams(window.location.search).get('extract');
    if (fromQuery === 'server' || fromQuery === 'browser' || fromQuery === 'auto') return fromQuery;
  } catch {
    /* ignore */
  }
  try {
    const saved = window.localStorage.getItem(EXTRACT_MODE_KEY);
    if (saved === 'server' || saved === 'browser') return saved;
  } catch {
    /* ignore */
  }
  return 'auto';
}

/**
 * Fetch a transcript + video metadata for one URL.
 * @param {string} url
 * @param {{ signal?: AbortSignal }} [options]
 */
export async function fetchTranscript(url, { signal } = {}) {
  const parsed = parseVideo(url);
  if (!parsed) {
    throw new ApiError(
      'That does not look like a YouTube video link. Use a youtube.com/watch, youtu.be or YouTube Shorts URL.',
      { code: 'INVALID_URL', status: 400 },
    );
  }

  const mode = resolveExtractMode();
  if (mode === 'server') return fetchFromServer(url, { signal });

  let browserError = null;
  try {
    return await extractInBrowser(parsed.id, { signal });
  } catch (error) {
    if (error?.name === 'AbortError' || signal?.aborted) throw error;
    browserError = error;
    if (mode === 'browser') throw browserError;
  }

  try {
    return await fetchFromServer(url, { signal });
  } catch (serverError) {
    if (serverError?.name === 'AbortError' || signal?.aborted) throw serverError;
    if (DEFINITIVE_CODES.has(serverError?.code)) throw serverError;
    if (DEFINITIVE_CODES.has(browserError?.code)) throw browserError;
    // Neither route worked. If there is no backend at all (static hosting),
    // the mirror message is the useful one; otherwise both are shown in order.
    if (serverError?.code === 'NO_BACKEND' || serverError?.code === 'NETWORK_ERROR') {
      throw browserError ?? serverError;
    }
    throw browserError ?? serverError;
  }
}

async function fetchFromServer(url, { signal } = {}) {
  const base = resolveApiBase();
  let response;
  try {
    response = await fetch(`${base}/api/transcript`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, lang: 'auto' }),
      signal,
    });
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw new ApiError(
      'Could not reach the analysis server. Check your internet connection, or start the app locally with "npm start".',
      { code: 'NETWORK_ERROR' },
    );
  }

  const contentType = response.headers.get('content-type') ?? '';
  let data = null;
  if (contentType.includes('application/json')) {
    try {
      data = await response.json();
    } catch {
      data = null;
    }
  }

  if (response.ok && data?.ok) return data;

  if (!data) {
    if (response.status === 404 || response.status === 405) {
      throw new ApiError(
        base
          ? 'The analysis server at that address did not answer like a TubeBrief server. Check the API server URL in Settings → Advanced.'
          : 'The transcript service is not connected. Run the app with "npm start" (or deploy it with the included render.yaml), then reload this page.',
        { code: 'NO_BACKEND', status: response.status },
      );
    }
    throw new ApiError(`The analysis server returned an unexpected response (HTTP ${response.status}).`, {
      code: 'BAD_RESPONSE',
      status: response.status,
    });
  }

  throw new ApiError(data?.error?.message || `The analysis server returned an error (HTTP ${response.status}).`, {
    code: data?.error?.code || 'HTTP_ERROR',
    status: response.status,
  });
}

/**
 * Fetch the list of videos for a YouTube channel.
 * This requires the TubeBrief server (local npm start / deployed server).
 * @param {string} url Channel URL, @handle, or channel ID
 * @param {{ signal?: AbortSignal, limit?: number }} [options]
 */
export async function fetchChannelVideos(url, { signal, limit = 500 } = {}) {
  const base = resolveApiBase();
  let response;
  try {
    response = await fetch(`${base}/api/channel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, limit }),
      signal,
    });
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw new ApiError(
      'Could not reach the TubeBrief server. Channel loading needs the server running (use "npm start" locally, or set your server URL in Settings > Advanced).',
      { code: 'NETWORK_ERROR' },
    );
  }

  const contentType = response.headers.get('content-type') ?? '';
  let data = null;
  if (contentType.includes('application/json')) {
    try {
      data = await response.json();
    } catch {
      data = null;
    }
  }

  if (response.ok && data?.ok) return data;

  if (!data) {
    if (response.status === 404 || response.status === 405) {
      throw new ApiError(
        base
          ? 'The server at that address does not support channel loading. Make sure it is a TubeBrief server with the latest version.'
          : 'Channel loading needs the TubeBrief server. Run the app with "npm start" and open it at http://localhost:4173 (or deploy the server).',
        { code: 'NO_BACKEND', status: response.status },
      );
    }
    throw new ApiError(`The server returned an unexpected response (HTTP ${response.status}).`, {
      code: 'BAD_RESPONSE',
      status: response.status,
    });
  }

  throw new ApiError(data?.error?.message || `The server returned an error (HTTP ${response.status}).`, {
    code: data?.error?.code || 'HTTP_ERROR',
    status: response.status,
  });
}
