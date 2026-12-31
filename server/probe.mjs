/**
 * TEMPORARY diagnostic probe (removed after choosing a datacenter fallback).
 * Runs a series of transcript-fetch candidates from the deployed server and
 * returns a compact summary of what works from this network.
 */

const UA_CHROME =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const UA_FIREFOX = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:128.0) Gecko/20100101 Firefox/128.0';
const UA_IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const COOKIE = 'CONSENT=YES+cb; SOCS=CAESEwgDEgk0ODE3Nzk3MjQaAmVuIAEaBgiA_LyaBg';

function extractJsonAfter(html, marker) {
  const start = html.indexOf(marker);
  if (start === -1) return null;
  const i = html.indexOf('{', start + marker.length);
  if (i === -1) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let j = i; j < html.length; j += 1) {
    const ch = html[j];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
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

function pageSummary(html) {
  const pr =
    extractJsonAfter(html, 'ytInitialPlayerResponse = ') ??
    extractJsonAfter(html, 'window["ytInitialPlayerResponse"] = ');
  const tracks = pr?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
  return {
    len: html.length,
    hasPR: Boolean(pr),
    playability: pr?.playabilityStatus?.status ?? null,
    reason: String(pr?.playabilityStatus?.reason ?? '').slice(0, 70),
    tracks: Array.isArray(tracks) ? tracks.length : 0,
    title: String(pr?.videoDetails?.title ?? '').slice(0, 40),
  };
}

async function getText(url, { headers = {}, timeout = 12000 } = {}) {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA_CHROME, 'Accept-Language': 'en-US,en;q=0.9', ...headers },
    signal: AbortSignal.timeout(timeout),
  });
  const text = await res.text();
  return { res, text };
}

async function attempt(label, fn) {
  const started = Date.now();
  try {
    const value = await fn();
    return { label, ms: Date.now() - started, ...value };
  } catch (error) {
    return { label, ms: Date.now() - started, error: String(error?.message || error).slice(0, 90) };
  }
}

const INVIDIOUS = [
  'https://yewtu.be',
  'https://inv.nadeko.net',
  'https://invidious.nerdvpn.de',
  'https://iv.melmac.space',
  'https://invidious.f5.si',
  'https://invidious.privacyredirect.com',
];
const PIPED = [
  'https://pipedapi.kavin.rocks',
  'https://pipedapi.adminforge.de',
  'https://pipedapi.leptons.xyz',
  'https://pipedapi.drgns.space',
  'https://piped-api.lunar.icu',
  'https://api.piped.yt',
];

export async function runProbe(id = 'jNQXAC9IVRw') {
  const watch = `https://www.youtube.com/watch?v=${id}&hl=en`;
  const tasks = [
    attempt('page-watch-plain', async () => {
      const { res, text } = await getText(watch);
      return { status: res.status, ...pageSummary(text) };
    }),
    attempt('page-watch-cookie', async () => {
      const { res, text } = await getText(`${watch}&bpctr=9999999999999&has_verified=1`, {
        headers: { Cookie: COOKIE },
      });
      return { status: res.status, ...pageSummary(text) };
    }),
    attempt('page-watch-firefox', async () => {
      const { res, text } = await getText(watch, { headers: { 'User-Agent': UA_FIREFOX } });
      return { status: res.status, ...pageSummary(text) };
    }),
    attempt('page-mobile', async () => {
      const { res, text } = await getText(`https://m.youtube.com/watch?v=${id}&hl=en`, {
        headers: { 'User-Agent': UA_IPHONE },
      });
      return { status: res.status, ...pageSummary(text) };
    }),
    attempt('page-music', async () => {
      const { res, text } = await getText(`https://music.youtube.com/watch?v=${id}&hl=en`);
      return { status: res.status, ...pageSummary(text) };
    }),
    attempt('page-embed', async () => {
      const { res, text } = await getText(`https://www.youtube.com/embed/${id}?hl=en`);
      return {
        status: res.status,
        len: text.length,
        hasTracks: text.includes('captionTracks'),
        hasPlayerResp: text.includes('ytInitialPlayerResponse'),
      };
    }),
    attempt('oembed', async () => {
      const { res, text } = await getText(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}&format=json`,
      );
      let title = '';
      try {
        title = JSON.parse(text).title;
      } catch {}
      return { status: res.status, title: String(title).slice(0, 40), len: text.length };
    }),
    attempt('proxy-allorigins', async () => {
      const { res, text } = await getText(`https://api.allorigins.win/raw?url=${encodeURIComponent(watch)}`, {
        timeout: 15000,
      });
      return { status: res.status, ...pageSummary(text) };
    }),
    attempt('proxy-codetabs', async () => {
      const { res, text } = await getText(`https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(watch)}`, {
        timeout: 15000,
      });
      return { status: res.status, ...pageSummary(text) };
    }),
    attempt('youtubetranscript-com', async () => {
      const { res, text } = await getText(`https://youtubetranscript.com/?server_vid2=${id}`);
      return {
        status: res.status,
        len: text.length,
        hasTextTag: text.includes('<text '),
        snippet: text.replace(/\s+/g, ' ').slice(0, 90),
      };
    }),
    attempt('tactiq', async () => {
      const res = await fetch('https://tactiq-apps-prod.tactiq.io/transcript', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': UA_CHROME, Origin: 'https://tactiq.io' },
        body: JSON.stringify({ videoUrl: `https://www.youtube.com/watch?v=${id}`, langCode: 'en' }),
        signal: AbortSignal.timeout(15000),
      });
      const text = await res.text();
      let keys = '';
      let count = 0;
      try {
        const j = JSON.parse(text);
        keys = Object.keys(j).join(',');
        count = Array.isArray(j.captions) ? j.captions.length : 0;
      } catch {}
      return { status: res.status, len: text.length, keys, count, snippet: text.replace(/\s+/g, ' ').slice(0, 70) };
    }),
    attempt('kome', async () => {
      const res = await fetch('https://api.kome.ai/api/tools/youtube-transcripts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': UA_CHROME, Origin: 'https://kome.ai' },
        body: JSON.stringify({ video_id: id, format: true }),
        signal: AbortSignal.timeout(15000),
      });
      const text = await res.text();
      let transcriptLen = 0;
      try {
        const j = JSON.parse(text);
        transcriptLen = String(j.transcript || '').length;
      } catch {}
      return { status: res.status, len: text.length, transcriptLen, snippet: text.replace(/\s+/g, ' ').slice(0, 70) };
    }),
    attempt('youtubetotranscript', async () => {
      const { res, text } = await getText(`https://youtubetotranscript.com/transcript?v=${id}`);
      return {
        status: res.status,
        len: text.length,
        hasTranscript: text.includes('transcript-segment'),
        snippet: text.replace(/\s+/g, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 90),
      };
    }),
    attempt('notegpt', async () => {
      const { res, text } = await getText(
        `https://notegpt.io/api/v2/video-transcript?platform=youtube&video_id=${id}`,
      );
      let transcriptLen = 0;
      try {
        const j = JSON.parse(text);
        transcriptLen = String(j?.data?.transcript || j?.transcript || '').length;
      } catch {}
      return { status: res.status, len: text.length, transcriptLen, snippet: text.replace(/\s+/g, ' ').slice(0, 70) };
    }),
    ...INVIDIOUS.map((base) =>
      attempt(`invidious:${new URL(base).host}`, async () => {
        const { res, text } = await getText(`${base}/api/v1/videos/${id}?fields=title,author,lengthSeconds,captions`, {
          timeout: 12000,
        });
        let title = '';
        let captions = -1;
        try {
          const j = JSON.parse(text);
          title = String(j.title || '');
          captions = Array.isArray(j.captions) ? j.captions.length : -1;
        } catch {}
        return { status: res.status, len: text.length, title: title.slice(0, 30), captions, snippet: text.replace(/\s+/g, ' ').slice(0, 60) };
      }),
    ),
    ...PIPED.map((base) =>
      attempt(`piped:${new URL(base).host}`, async () => {
        const { res, text } = await getText(`${base}/streams/${id}`, { timeout: 12000 });
        let title = '';
        let subs = -1;
        let autoSubs = 0;
        try {
          const j = JSON.parse(text);
          title = String(j.title || '');
          subs = Array.isArray(j.subtitles) ? j.subtitles.length : -1;
          autoSubs = Array.isArray(j.subtitles) ? j.subtitles.filter((s) => s.autoGenerated).length : 0;
        } catch {}
        return { status: res.status, len: text.length, title: title.slice(0, 30), subs, autoSubs, snippet: text.replace(/\s+/g, ' ').slice(0, 60) };
      }),
    ),
  ];

  const results = await Promise.all(tasks.map((task) => Promise.resolve(task).catch((error) => ({ label: '?', error: String(error) }))));
  return { id, at: new Date().toISOString(), results };
}
