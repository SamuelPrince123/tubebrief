/** Browser-side client for the /api/transcript endpoint. */

export class ApiError extends Error {
  constructor(message, { code = 'UNKNOWN', status = 0, retryAfter = 0 } = {}) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

const API_BASE_STORAGE_KEY = 'tubebrief.v1.apiBase';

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

/**
 * Fetch a transcript + video metadata for one URL.
 * @param {string} url
 * @param {{ signal?: AbortSignal }} [options]
 */
export async function fetchTranscript(url, { signal } = {}) {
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
