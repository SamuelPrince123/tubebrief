/**
 * Browser-side transcript extraction.
 *
 * YouTube blocks requests from cloud/datacenter servers (like Render), but the
 * visitor's own browser is on a residential connection. This module asks public
 * Invidious-API mirrors (which send permissive CORS headers) for the video's
 * caption list and WebVTT track, then normalizes it into the same shape the
 * TubeBrief backend returns.
 */

import { ApiError } from './errors.js';
import {
  buildTranscript,
  normalizeCaptionTracks,
  parseVtt,
  pickCaptionTrack,
} from './vtt.js';

/**
 * Public Invidious-compatible instances, tried in order. The first one is the
 * primary; the rest are fallbacks. The official instance list is also queried
 * at runtime (see discoverInstances) so new instances can be picked up.
 */
export const INVIDIOUS_INSTANCES = [
  'https://yt.chocolatemoo53.com',
  'https://invidious.tiekoetter.com',
  'https://inv.nadeko.net',
  'https://yewtu.be',
  'https://invidious.nerdvpn.de',
  'https://invidious.privacyredirect.com',
  'https://inv.tux.pizza',
  'https://invidious.f5.si',
  'https://iv.melmac.space',
  'https://invidious.jing.rocks',
  'https://invidious.protokolla.fi',
  'https://invidious.reallyaweso.me',
  'https://invidious.drgns.space',
  'https://iv.datura.network',
  'https://invidious.privacydev.net',
  'https://invidious.einfachzocken.eu',
];

const INSTANCE_LIST_URL = 'https://api.invidious.io/instances.json?sort_by=type,users';
const PREFERRED_INSTANCE_KEY = 'tubebrief.v1.mirror';
const FAILURE_COOLDOWN_MS = 5 * 60 * 1000;
const INFO_TIMEOUT_MS = 8000;
const CAPTION_TIMEOUT_MS = 20000;
const DISCOVERY_TIMEOUT_MS = 6000;

const failedUntil = new Map();

function abortError() {
  try {
    return new DOMException('The operation was aborted.', 'AbortError');
  } catch {
    const error = new Error('The operation was aborted.');
    error.name = 'AbortError';
    return error;
  }
}

function isAbort(error, signal) {
  return error?.name === 'AbortError' || Boolean(signal?.aborted);
}

function readPreferredInstance() {
  try {
    return window.localStorage.getItem(PREFERRED_INSTANCE_KEY) ?? '';
  } catch {
    return '';
  }
}

function rememberInstance(base) {
  try {
    window.localStorage.setItem(PREFERRED_INSTANCE_KEY, base);
  } catch {
    /* storage may be unavailable */
  }
}

async function fetchWithTimeout(url, { signal, timeoutMs, headers = {} } = {}) {
  if (signal?.aborted) throw abortError();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  signal?.addEventListener?.('abort', onAbort, { once: true });
  try {
    return await fetch(url, { signal: controller.signal, headers });
  } catch (error) {
    if (signal?.aborted) throw abortError();
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.('abort', onAbort);
  }
}

/** Ask the official Invidious directory for other public API instances. */
async function discoverInstances(signal) {
  try {
    const res = await fetchWithTimeout(INSTANCE_LIST_URL, {
      signal,
      timeoutMs: DISCOVERY_TIMEOUT_MS,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return [];
    const list = await res.json();
    if (!Array.isArray(list)) return [];
    return list
      .filter(([, details]) => details && details.type === 'https' && details.api !== false)
      .map(([host, details]) => String(details.uri || `https://${host}`).replace(/\/+$/, ''))
      .filter((base) => /^https:\/\//.test(base) && !/\.(onion|i2p)$/i.test(base));
  } catch {
    return [];
  }
}

function orderInstances(instances) {
  const preferred = readPreferredInstance();
  const now = Date.now();
  const seen = new Set();
  const healthy = [];
  const cooling = [];
  for (const raw of instances) {
    const base = String(raw ?? '').replace(/\/+$/, '');
    if (!base || seen.has(base)) continue;
    seen.add(base);
    if ((failedUntil.get(base) ?? 0) > now) cooling.push(base);
    else healthy.push(base);
  }
  const preferFirst = (list) => {
    const index = list.indexOf(preferred);
    if (index > 0) list.unshift(...list.splice(index, 1));
    return list;
  };
  return [...preferFirst(healthy), ...preferFirst(cooling)];
}

function captionUrl(base, videoId, track) {
  if (track.url) {
    try {
      return new URL(track.url, `${base}/`).toString();
    } catch {
      /* fall through to the constructed URL */
    }
  }
  return `${base}/api/v1/captions/${encodeURIComponent(videoId)}?label=${encodeURIComponent(track.label)}`;
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

async function fetchCaptionList(base, videoId, signal) {
  try {
    const res = await fetchWithTimeout(`${base}/api/v1/captions/${encodeURIComponent(videoId)}`, {
      signal,
      timeoutMs: INFO_TIMEOUT_MS,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return [];
    const data = await readJson(res);
    return normalizeCaptionTracks(data?.captions);
  } catch (error) {
    if (isAbort(error, signal)) throw error;
    return [];
  }
}

/**
 * Extract metadata + transcript for a video ID using public mirrors.
 *
 * @param {string} videoId 11-character YouTube video ID
 * @param {{ signal?: AbortSignal, preferredLanguage?: string, instances?: string[] }} [options]
 */
export async function extractInBrowser(
  videoId,
  { signal, preferredLanguage = 'auto', instances = INVIDIOUS_INSTANCES } = {},
) {
  const ordered = orderInstances(instances);
  const discovery = discoverInstances(signal).catch(() => []);
  const queue = [...ordered];
  const tried = new Set(queue);
  let discoveryConsumed = false;
  let sawWorkingInstance = false;
  let noCaptions = false;

  while (queue.length > 0 || !discoveryConsumed) {
    if (signal?.aborted) throw abortError();
    let base;
    if (queue.length > 0) {
      base = queue.shift();
    } else {
      discoveryConsumed = true;
      const extra = await discovery;
      for (const candidate of orderInstances(extra)) {
        if (tried.has(candidate)) continue;
        tried.add(candidate);
        queue.push(candidate);
      }
      if (queue.length === 0) break;
      continue;
    }

    try {
      const infoUrl = `${base}/api/v1/videos/${encodeURIComponent(videoId)}?fields=title,author,lengthSeconds,viewCount,keywords,captions`;
      const res = await fetchWithTimeout(infoUrl, {
        signal,
        timeoutMs: INFO_TIMEOUT_MS,
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const info = await readJson(res);
      if (!info || typeof info.title !== 'string' || !info.title.trim()) {
        throw new Error('Unexpected response');
      }

      let captions = normalizeCaptionTracks(info.captions);
      if (captions.length === 0) captions = await fetchCaptionList(base, videoId, signal);
      sawWorkingInstance = true;

      if (captions.length === 0) {
        noCaptions = true;
        markFailed(base);
        continue;
      }

      const track = pickCaptionTrack(captions, preferredLanguage);
      if (!track) {
        noCaptions = true;
        markFailed(base);
        continue;
      }

      const captionRes = await fetchWithTimeout(captionUrl(base, videoId, track), {
        signal,
        timeoutMs: CAPTION_TIMEOUT_MS,
        headers: { Accept: 'text/vtt, text/plain, */*' },
      });
      if (!captionRes.ok) throw new Error(`Caption HTTP ${captionRes.status}`);
      const vtt = await captionRes.text();
      const segments = parseVtt(vtt);
      if (segments.length === 0) throw new Error('Caption track contained no text');

      failedUntil.delete(base);
      rememberInstance(base);

      const author = String(info.author ?? '').trim().replace(/^@/, '') || 'Unknown channel';
      return {
        ok: true,
        video: {
          id: videoId,
          title: String(info.title).trim(),
          author,
          thumbnail: `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/hqdefault.jpg`,
          lengthSeconds: Number(info.lengthSeconds) || 0,
          viewCount: Number(info.viewCount) || 0,
          keywords: Array.isArray(info.keywords) ? info.keywords.slice(0, 15).map(String) : [],
        },
        transcript: buildTranscript(track, segments),
        meta: {
          service: 'tubebrief',
          version: '1.1.0',
          source: 'browser-mirror',
          instance: base,
        },
      };
    } catch (error) {
      if (isAbort(error, signal)) throw abortError();
      markFailed(base);
    }
  }

  if (noCaptions) {
    throw new ApiError(
      'This video has no captions (neither manual nor auto-generated), so there is no script to analyze. Try a video with subtitles enabled.',
      { code: 'NO_CAPTIONS', status: 404 },
    );
  }
  if (sawWorkingInstance) {
    throw new ApiError(
      'The public transcript mirrors answered, but none returned readable captions for this video. Wait a moment and press Retry.',
      { code: 'TRANSCRIPT_UNAVAILABLE', status: 503 },
    );
  }
  throw new ApiError(
    'Could not reach any public YouTube transcript mirror. They may be busy or blocked on this network — wait a moment and press Retry.',
    { code: 'MIRRORS_UNAVAILABLE', status: 503 },
  );
}

function markFailed(base) {
  failedUntil.set(base, Date.now() + FAILURE_COOLDOWN_MS);
}
