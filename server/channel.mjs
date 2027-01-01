/**
 * Channel video listing for TubeBrief.
 *
 * Fetches a public YouTube channel's "Videos" tab and follows continuation
 * tokens so the UI can show hundreds of videos with thumbnails and titles.
 * No API key needed; this reads the same public ytInitialData the browser gets.
 */

import { AppError } from './youtube.mjs';

const WEB_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const CONSENT_COOKIE = 'CONSENT=YES+cb; SOCS=CAESEwgDEgk0ODE3Nzk3MjQaAmVuIAEaBgiA_LyaBg';

const PAGE_TIMEOUT_MS = 20_000;
const BROWSE_TIMEOUT_MS = 20_000;
const MAX_PAGES = 40; // safety cap (~1200 videos max)

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 20_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (error) {
    if (error?.name === 'AbortError' || error?.name === 'TimeoutError') {
      throw new AppError(
        'FETCH_TIMEOUT',
        'The request to YouTube timed out. Please check your connection and try again.',
        504,
      );
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function extractJsonAfter(html, marker) {
  const start = html.indexOf(marker);
  if (start === -1) return null;
  const i = start + marker.length;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let j = i; j < html.length; j += 1) {
    const ch = html[j];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === '"') inString = !inString;
    if (inString) continue;
    if (ch === '{') depth += 1;
    if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(html.slice(i, j + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function extractStringField(html, name) {
  // Matches "NAME":"value" or 'NAME':'value' in inline script config
  const re = new RegExp(`"${name}"\\s*:\\s*"([^"]+)"`);
  const m = html.match(re);
  return m ? m[1] : null;
}

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '\u2013',
  mdash: '\u2014',
  hellip: '\u2026',
};

function decodeEntitiesOnce(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity) => {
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

function cleanText(text) {
  let out = String(text ?? '');
  for (let i = 0; i < 2; i += 1) out = decodeEntitiesOnce(out);
  return out.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

function textOf(node) {
  if (!node) return '';
  if (typeof node === 'string') return cleanText(node);
  if (typeof node.simpleText === 'string') return cleanText(node.simpleText);
  if (Array.isArray(node.runs)) return cleanText(node.runs.map((r) => r.text || '').join(''));
  return '';
}

function parseDurationToSeconds(text) {
  const t = cleanText(text);
  if (!t) return 0;
  const parts = t.split(':').map((p) => Number.parseInt(p, 10));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 1) return parts[0];
  return 0;
}

function parseViewCountText(text) {
  const t = cleanText(text).toLowerCase().replace(/,/g, '');
  if (!t) return 0;
  if (/no views/.test(t)) return 0;
  // "1,234 views" / "1.2M views" / "1.3 million views" / "1.3M"
  const m = t.match(/([\d.]+)\s*([kmb]|thousand|million|billion)?\s*(?:views?)?/) ;
  if (!m) return 0;
  const num = Number.parseFloat(m[1]);
  if (!Number.isFinite(num)) return 0;
  const suffix = (m[2] || '').toLowerCase();
  const mult = { k: 1_000, m: 1_000_000, b: 1_000_000_000, thousand: 1_000, million: 1_000_000, billion: 1_000_000_000 }[suffix] || 1;
  // Guard: don't treat plain small numbers that aren't view-like as views (e.g. "2" from "2w ago")
  if (!suffix && !/views?/.test(t) && num < 1000) return 0;
  return Math.round(num * mult);
}

function normalizeChannelInput(input) {
  let raw = String(input ?? '').trim();
  if (!raw) {
    throw new AppError('INVALID_CHANNEL', 'Paste a YouTube channel link, @handle, or channel ID.', 400);
  }

  // Bare @handle
  if (/^@[A-Za-z0-9._-]{2,100}$/.test(raw)) {
    return { videosUrl: `https://www.youtube.com/${raw}/videos`, label: raw };
  }
  // Bare channel ID
  if (/^UC[A-Za-z0-9_-]{22}$/.test(raw)) {
    return { videosUrl: `https://www.youtube.com/channel/${raw}/videos`, label: raw };
  }

  // Add protocol if missing
  if (!/^https?:\/\//i.test(raw)) raw = `https://${raw}`;

  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new AppError('INVALID_CHANNEL', 'That does not look like a valid YouTube channel link.', 400);
  }

  const host = url.hostname.replace(/^www\.|^m\./i, '').toLowerCase();
  if (host !== 'youtube.com' && host !== 'youtube-nocookie.com') {
    throw new AppError('INVALID_CHANNEL', 'Please paste a YouTube channel link (youtube.com/@handle or /channel/...).', 400);
  }

  const path = url.pathname.replace(/\/+$/, '') || '/';
  // /@handle or /@handle/videos etc
  const handleMatch = path.match(/^\/(@[A-Za-z0-9._-]{2,100})(?:\/.*)?$/);
  if (handleMatch) {
    const handle = handleMatch[1];
    return { videosUrl: `https://www.youtube.com/${handle}/videos`, label: handle };
  }
  // /channel/UC...
  const channelMatch = path.match(/^\/channel\/(UC[A-Za-z0-9_-]{22})(?:\/.*)?$/);
  if (channelMatch) {
    const id = channelMatch[1];
    return { videosUrl: `https://www.youtube.com/channel/${id}/videos`, label: id };
  }
  // /user/NAME or /c/NAME (legacy)
  const legacyMatch = path.match(/^\/(user|c)\/([A-Za-z0-9._-]+)(?:\/.*)?$/);
  if (legacyMatch) {
    const [, kind, name] = legacyMatch;
    return { videosUrl: `https://www.youtube.com/${kind}/${name}/videos`, label: name };
  }

  // Could also be a watch URL - not a channel
  if (/^\/watch/.test(path) || /^\/shorts\//.test(path) || /^\/embed\//.test(path)) {
    throw new AppError(
      'INVALID_CHANNEL',
      'That looks like a video link. To load a channel, paste the channel URL (like youtube.com/@ChannelName).',
      400,
    );
  }

  // Fallback: try treating the path as a handle-like thing or just use as-is with /videos
  // e.g. youtube.com/SomeName
  const simple = path.match(/^\/([A-Za-z0-9._-]{2,100})$/);
  if (simple) {
    return { videosUrl: `https://www.youtube.com/${path}/videos`, label: simple[1] };
  }

  throw new AppError(
    'INVALID_CHANNEL',
    'Could not recognize this as a YouTube channel. Try a link like https://www.youtube.com/@ChannelName or /channel/UC....',
    400,
  );
}

function pickThumb(videoId) {
  return `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/hqdefault.jpg`;
}

function parseVideoRenderer(vr) {
  if (!vr || typeof vr !== 'object') return null;
  const videoId = typeof vr.videoId === 'string' ? vr.videoId : null;
  if (!videoId || !/^[A-Za-z0-9_-]{11}$/.test(videoId)) return null;

  const title = textOf(vr.title) || 'Untitled video';
  const lengthText = textOf(vr.lengthText);
  const lengthSeconds = parseDurationToSeconds(lengthText);
  const viewText = textOf(vr.viewCountText) || textOf(vr.shortViewCountText);
  const viewCount = parseViewCountText(viewText);
  const published = textOf(vr.publishedTimeText);

  const badges = Array.isArray(vr.badges) ? vr.badges : [];
  const isLive = badges.some((b) => {
    const label = textOf(b?.metadataBadgeRenderer?.label).toLowerCase();
    return label.includes('live');
  });
  const isUpcoming = Boolean(vr.upcomingEventData);

  return {
    id: videoId,
    title,
    url: `https://www.youtube.com/watch?v=${videoId}`,
    thumbnail: pickThumb(videoId),
    duration: lengthText || '',
    lengthSeconds,
    views: viewCount,
    viewText,
    published,
    isLive,
    isUpcoming,
  };
}

function parseLockupViewModel(vm) {
  if (!vm || typeof vm !== 'object') return null;
  const videoId = typeof vm.contentId === 'string' ? vm.contentId : null;
  if (!videoId || !/^[A-Za-z0-9_-]{11}$/.test(videoId)) return null;

  const contentType = String(vm.contentType || '');
  // Only accept videos (skip shorts shelves that may appear differently, playlists, etc.)
  if (contentType && contentType !== 'LOCKUP_CONTENT_TYPE_VIDEO') return null;

  const meta = vm.metadata?.lockupMetadataViewModel;
  const title = cleanText(meta?.title?.content) || 'Untitled video';

  // Duration from thumbnail badge overlays
  let lengthText = '';
  const overlays = vm.contentImage?.thumbnailViewModel?.overlays || [];
  for (const overlay of overlays) {
    const badges = overlay?.thumbnailBottomOverlayViewModel?.badges || [];
    for (const b of badges) {
      const t = cleanText(b?.thumbnailBadgeViewModel?.text);
      if (t && /\d+:\d+/.test(t)) { lengthText = t; break; }
    }
    if (lengthText) break;
  }
  const lengthSeconds = parseDurationToSeconds(lengthText);

  // Views + published from metadata rows
  let viewText = '';
  let published = '';
  const rows = meta?.metadata?.contentMetadataViewModel?.metadataRows || [];
  for (const row of rows) {
    const parts = row?.metadataParts || [];
    for (const part of parts) {
      const text = cleanText(part?.text?.content);
      if (!text) continue;
      const a11y = cleanText(part?.accessibilityLabel);
      const combined = `${text} ${a11y}`.toLowerCase();
      if (/view/.test(combined)) {
        viewText = text;
      } else if (/\bago\b|hour|day|week|month|year|minute|second/i.test(combined)) {
        published = text;
      }
    }
  }
  // Fallback: assume first part = views, second = published
  if (!viewText && !published && rows.length) {
    const parts = rows[0]?.metadataParts || [];
    if (parts[0]?.text?.content) viewText = cleanText(parts[0].text.content);
    if (parts[1]?.text?.content) published = cleanText(parts[1].text.content);
  }

  let viewCount = parseViewCountText(viewText);
  if (!viewCount) {
    // try accessibility labels
    const a11y = (rows[0]?.metadataParts || []).map((p) => cleanText(p?.accessibilityLabel)).join(' ');
    viewCount = parseViewCountText(a11y);
    if (viewCount && !viewText) {
      // keep viewText empty; frontend can fall back to formatted count
    }
  }
  if (viewText && !/views?/i.test(viewText)) viewText = `${viewText} views`;

  return {
    id: videoId,
    title,
    url: `https://www.youtube.com/watch?v=${videoId}`,
    thumbnail: pickThumb(videoId),
    duration: lengthText || '',
    lengthSeconds,
    views: viewCount,
    viewText,
    published,
    isLive: /\bLIVE\b/i.test(lengthText) || false,
    isUpcoming: false,
  };
}

function collectFromContents(contents, out, seen) {
  if (!Array.isArray(contents)) return;
  for (const item of contents) {
    if (!item || typeof item !== 'object') continue;

    // Modern layout: richItemRenderer -> content -> lockupViewModel
    const lockup = item.richItemRenderer?.content?.lockupViewModel;
    if (lockup) {
      const parsed = parseLockupViewModel(lockup);
      if (parsed && !seen.has(parsed.id)) {
        seen.add(parsed.id);
        out.push(parsed);
      }
      continue;
    }

    // richItemRenderer -> content -> videoRenderer
    const rich = item.richItemRenderer?.content?.videoRenderer;
    if (rich) {
      const parsed = parseVideoRenderer(rich);
      if (parsed && !seen.has(parsed.id)) {
        seen.add(parsed.id);
        out.push(parsed);
      }
      continue;
    }

    // direct videoRenderer
    if (item.videoRenderer) {
      const parsed = parseVideoRenderer(item.videoRenderer);
      if (parsed && !seen.has(parsed.id)) {
        seen.add(parsed.id);
        out.push(parsed);
      }
      continue;
    }

    // gridVideoRenderer (older layout)
    if (item.gridVideoRenderer) {
      const parsed = parseVideoRenderer(item.gridVideoRenderer);
      if (parsed && !seen.has(parsed.id)) {
        seen.add(parsed.id);
        out.push(parsed);
      }
      continue;
    }

    // continuationItemRenderer is handled separately
    // nested shelves/sections
    const sectionContents =
      item.itemSectionRenderer?.contents ||
      item.shelfRenderer?.content?.expandedShelfContentsRenderer?.items ||
      item.richSectionRenderer?.content?.richShelfRenderer?.contents ||
      item.richGridRenderer?.contents ||
      null;
    if (Array.isArray(sectionContents)) {
      collectFromContents(sectionContents, out, seen);
    }

    // Sometimes nested under tabRenderer content
    const tabContents = item.tabRenderer?.content?.richGridRenderer?.contents;
    if (Array.isArray(tabContents)) {
      collectFromContents(tabContents, out, seen);
    }
  }
}

function findContinuationToken(contents) {
  if (!Array.isArray(contents)) return null;
  for (const item of contents) {
    if (!item || typeof item !== 'object') continue;
    const token =
      item.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token ||
      item.continuationItemRenderer?.continuationEndpoint?.commandExecutorCommand?.commands
        ?.map((c) => c?.continuationCommand?.token)
        .find(Boolean) ||
      null;
    if (token) return token;

    // nested
    const nested =
      item.richSectionRenderer?.content?.richShelfRenderer?.contents ||
      item.itemSectionRenderer?.contents ||
      item.gridRenderer?.items ||
      null;
    if (Array.isArray(nested)) {
      const t = findContinuationToken(nested);
      if (t) return t;
    }
  }
  return null;
}

function findVideosTabContents(ytInitialData) {
  const tabs = ytInitialData?.contents?.twoColumnBrowseResultsRenderer?.tabs;
  if (!Array.isArray(tabs)) return null;
  // Prefer the "Videos" tab (selected or by title)
  for (const tab of tabs) {
    const tr = tab?.tabRenderer;
    if (!tr) continue;
    const title = cleanText(tr.title).toLowerCase();
    const selected = Boolean(tr.selected);
    if (title === 'videos' || (selected && tr.content?.richGridRenderer)) {
      const contents = tr.content?.richGridRenderer?.contents;
      if (Array.isArray(contents)) return contents;
    }
  }
  // Fallback: any tab with richGridRenderer contents
  for (const tab of tabs) {
    const contents = tab?.tabRenderer?.content?.richGridRenderer?.contents;
    if (Array.isArray(contents)) return contents;
  }
  // Older layout
  const sectionList =
    ytInitialData?.contents?.twoColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents;
  if (Array.isArray(sectionList)) return sectionList;
  return null;
}

function extractChannelMeta(ytInitialData, html) {
  const header =
    ytInitialData?.metadata?.channelMetadataRenderer ||
    ytInitialData?.microformat?.microformatDataRenderer ||
    {};
  const name =
    cleanText(header.title) ||
    cleanText(ytInitialData?.header?.pageHeaderRenderer?.pageTitle) ||
    cleanText(ytInitialData?.header?.c4TabbedHeaderRenderer?.title) ||
    extractMetaContent(html, 'og:title') ||
    'YouTube channel';
  const channelId =
    header.externalId ||
    ytInitialData?.header?.c4TabbedHeaderRenderer?.channelId ||
    ytInitialData?.header?.pageHeaderRenderer?.content?.pageHeaderViewModel?.metadata?.contentMetadataViewModel?.metadataRows?.[0]?.metadataParts?.[0]?.text?.content ||
    '';
  let avatar =
    ytInitialData?.header?.c4TabbedHeaderRenderer?.avatar?.thumbnails?.slice(-1)?.[0]?.url ||
    ytInitialData?.metadata?.channelMetadataRenderer?.avatar?.thumbnails?.slice(-1)?.[0]?.url ||
    '';
  if (avatar.startsWith('//')) avatar = `https:${avatar}`;
  const description = cleanText(header.description || '');
  const handle = cleanText(header.vanityChannelUrl || '').split('/').pop() || '';
  const canonical = cleanText(header.channelUrl || header.vanityChannelUrl || '');

  return { name, channelId, avatar, description, handle, url: canonical };
}

function extractMetaContent(html, property) {
  const re = new RegExp(`<meta[^>]+(?:property|name)=["']${property}["'][^>]+content=["']([^"']+)["']`, 'i');
  const m = html.match(re);
  return m ? cleanText(m[1]) : '';
}

function extractInnertubeConfig(html) {
  const apiKey = extractStringField(html, 'INNERTUBE_API_KEY');
  const context = extractJsonAfter(html, '"INNERTUBE_CONTEXT":') || extractJsonAfter(html, 'INNERTUBE_CONTEXT":');
  // extractJsonAfter expects marker ending with {; INNERTUBE_CONTEXT value is an object
  // But our extractJsonAfter looks for the '{' after marker. So "INNERTUBE_CONTEXT": gives us the object.
  // However we need to be careful: the marker as written includes "INNERTUBE_CONTEXT": which means next char may be space then {
  // Our function starts at marker.length and searches forward for { - which works.
  let ctx = context;
  if (!ctx) {
    // Try alternate pattern
    const alt = extractJsonAfter(html, 'INNERTUBE_CONTEXT = ');
    ctx = alt;
  }
  const clientVersion = ctx?.client?.clientVersion || extractStringField(html, 'INNERTUBE_CONTEXT_CLIENT_VERSION') || '2.20240101.00.00';
  return { apiKey, context: ctx, clientVersion };
}

async function fetchBrowseContinuation(continuation, config) {
  const apiKey = config.apiKey;
  if (!apiKey) throw new Error('Missing INNERTUBE_API_KEY');
  const endpoint = `https://www.youtube.com/youtubei/v1/browse?key=${encodeURIComponent(apiKey)}&prettyPrint=false`;

  const context = config.context && config.context.client
    ? config.context
    : {
        client: {
          clientName: 'WEB',
          clientVersion: config.clientVersion || '2.20240101.00.00',
          hl: 'en',
          gl: 'US',
        },
      };

  const body = {
    context,
    continuation,
  };

  const res = await fetchWithTimeout(
    endpoint,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': WEB_UA,
        'Accept-Language': 'en-US,en;q=0.9',
        Origin: 'https://www.youtube.com',
        Referer: 'https://www.youtube.com/',
        Cookie: CONSENT_COOKIE,
      },
      body: JSON.stringify(body),
    },
    BROWSE_TIMEOUT_MS,
  );

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Browse continuation failed (HTTP ${res.status}) ${text.slice(0, 120)}`);
  }
  return res.json();
}

function collectFromContinuationResponse(json, out, seen) {
  const actions = json?.onResponseReceivedActions || json?.onResponseReceivedEndpoints || [];
  let token = null;
  for (const action of actions) {
    const items =
      action?.reloadContinuationItemsCommand?.continuationItems ||
      action?.appendContinuationItemsAction?.continuationItems ||
      [];
    if (Array.isArray(items)) {
      collectFromContents(items, out, seen);
      const t = findContinuationToken(items);
      if (t) token = t;
    }
  }
  // Also some responses nest differently
  if (!token) {
    // deep fallback: walk continuationItems anywhere at top-ish level
    const direct = json?.continuationContents?.gridContinuation?.items || json?.continuationContents?.richGridContinuation?.contents;
    if (Array.isArray(direct)) {
      collectFromContents(direct, out, seen);
      token = findContinuationToken(direct) || token;
    }
  }
  return token;
}

/**
 * List videos from a public YouTube channel.
 *
 * @param {string} input Channel URL, @handle, or channel ID
 * @param {{ limit?: number, onProgress?: (info: {count:number}) => void }} [options]
 * @returns {Promise<{ channel: object, videos: Array<object>, total: number, truncated: boolean }>}
 */
export async function listChannelVideos(input, options = {}) {
  const limit = Math.max(1, Math.min(Number(options.limit) || 500, 1000));
  const { videosUrl, label } = normalizeChannelInput(input);

  const res = await fetchWithTimeout(
    videosUrl,
    {
      redirect: 'follow',
      headers: {
        'User-Agent': WEB_UA,
        'Accept-Language': 'en-US,en;q=0.9',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        Cookie: CONSENT_COOKIE,
      },
    },
    PAGE_TIMEOUT_MS,
  );

  if (!res.ok) {
    if (res.status === 404) {
      throw new AppError('CHANNEL_NOT_FOUND', `Could not find a YouTube channel for "${label}". Check the link or handle.`, 404);
    }
    throw new AppError('UPSTREAM_BLOCKED', `YouTube did not return the channel page (HTTP ${res.status}). Please try again.`, 503);
  }

  const finalUrl = res.url || videosUrl;
  const html = await res.text();

  const ytInitialData =
    extractJsonAfter(html, 'var ytInitialData = ') ||
    extractJsonAfter(html, 'window["ytInitialData"] = ') ||
    extractJsonAfter(html, 'ytInitialData = ');

  if (!ytInitialData) {
    // Sometimes YouTube returns a consent/redirect page or bot check
    if (/consent\.youtube\.com|Before you continue/i.test(html)) {
      throw new AppError('UPSTREAM_BLOCKED', 'YouTube showed a consent page instead of the channel. Please try again.', 503);
    }
    throw new AppError(
      'UPSTREAM_BLOCKED',
      'YouTube did not return a readable channel page. This is usually temporary �?" try again in a moment.',
      503,
    );
  }

  // Detect "This channel does not exist" / error states
  const alerts = ytInitialData?.alerts || [];
  const hasError = alerts.some((a) => a?.alertRenderer?.type === 'ERROR');

  const channel = extractChannelMeta(ytInitialData, html);
  // Prefer canonical URL from page if available
  if (finalUrl && finalUrl.includes('youtube.com/')) {
    channel.pageUrl = finalUrl.split('?')[0];
  } else {
    channel.pageUrl = videosUrl;
  }

  const contents = findVideosTabContents(ytInitialData);
  const videos = [];
  const seen = new Set();

  if (Array.isArray(contents)) {
    collectFromContents(contents, videos, seen);
  } else {
    // Try a broader walk
    const tabs = ytInitialData?.contents?.twoColumnBrowseResultsRenderer?.tabs || [];
    for (const tab of tabs) {
      const c = tab?.tabRenderer?.content?.richGridRenderer?.contents;
      if (Array.isArray(c)) collectFromContents(c, videos, seen);
    }
  }

  let continuation = Array.isArray(contents) ? findContinuationToken(contents) : null;
  const config = extractInnertubeConfig(html);

  // Follow continuations
  let pages = 0;
  while (continuation && videos.length < limit && pages < MAX_PAGES) {
    pages += 1;
    let json;
    try {
      json = await fetchBrowseContinuation(continuation, config);
    } catch (err) {
      // If we already got some videos, return what we have instead of failing hard
      if (videos.length > 0) {
        console.warn(`[channel] continuation stopped at page ${pages}: ${err?.message || err}`);
        break;
      }
      throw new AppError(
        'UPSTREAM_BLOCKED',
        'Could not load more videos from this channel. Please try again.',
        503,
      );
    }
    const before = videos.length;
    const nextToken = collectFromContinuationResponse(json, videos, seen);
    // Stop if no progress (prevents infinite loop)
    if (videos.length === before && !nextToken) break;
    continuation = nextToken;
    if (typeof options.onProgress === 'function') {
      try { options.onProgress({ count: videos.length }); } catch { /* ignore */ }
    }
    // small polite delay
    if (continuation && videos.length < limit) await sleep(150);
  }

  if (videos.length === 0 && hasError) {
    throw new AppError('CHANNEL_NOT_FOUND', `Could not find a YouTube channel for "${label}". Check the link or handle.`, 404);
  }

  if (videos.length === 0) {
    // Could be a channel with no public videos, or layout we didn't parse
    throw new AppError(
      'NO_VIDEOS',
      'No public videos were found on this channel. The channel may have no uploads, or YouTube may have changed its page layout.',
      404,
    );
  }

  const trimmed = videos.slice(0, limit);
  return {
    channel,
    videos: trimmed,
    total: trimmed.length,
    truncated: Boolean(continuation && videos.length >= limit),
  };
}

