/**
 * TEMPORARY diagnostic probe (removed after choosing a datacenter fallback).
 * Tests which InnerTube clients can return caption tracks from this server.
 */

import { BG, GOOG_API_KEY, buildURL } from 'bgutils-js';
import { JSDOM } from 'jsdom';

const CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const COOKIE = 'CONSENT=YES+cb; SOCS=CAESEwgDEgk0ODE3Nzk3MjQaAmVuIAEaBgiA_LyaBg';
const REQUEST_KEY = 'O43z0dpjhgX20SCx4KAo';
const WEB_KEY = 'AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8';
const IOS_KEY = 'AIzaSyB-63vPrdThhKuerbB2N_l7Kwwcxj6yUAc';

let domReady = false;
async function mintToken(videoId, visitorData) {
  if (!domReady) {
    const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>', { url: 'https://www.youtube.com/' });
    Object.assign(globalThis, {
      window: dom.window,
      document: dom.window.document,
      location: dom.window.location,
      origin: dom.window.origin,
    });
    domReady = true;
  }
  const bgConfig = {
    fetch: (url, options) => fetch(url, { ...options, signal: options?.signal ?? AbortSignal.timeout(25000) }),
    globalObj: globalThis,
    requestKey: REQUEST_KEY,
    identifier: visitorData || '',
  };
  const challenge = await BG.Challenge.create(bgConfig);
  new Function(challenge.interpreterJavascript.privateDoNotAccessOrElseSafeScriptWrappedValue)();
  const botguard = await BG.BotGuardClient.create({
    program: challenge.program,
    globalName: challenge.globalName,
    globalObj: globalThis,
  });
  const webPoSignalOutput = [];
  const botguardResponse = await botguard.snapshot({ webPoSignalOutput });
  const itRes = await fetch(buildURL('GenerateIT', false), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json+protobuf',
      'x-goog-api-key': GOOG_API_KEY,
      'x-user-agent': 'grpc-web-javascript/0.1',
    },
    body: JSON.stringify([REQUEST_KEY, botguardResponse]),
    signal: AbortSignal.timeout(25000),
  });
  if (!itRes.ok) throw new Error(`GenerateIT HTTP ${itRes.status}`);
  const itJson = await itRes.json();
  const minter = await BG.WebPoMinter.create({ integrityToken: itJson[0] }, webPoSignalOutput);
  return minter.mintAsWebsafeString(videoId);
}

export async function runProbe(videoId = 'jNQXAC9IVRw') {
  const out = { videoId, at: new Date().toISOString(), steps: [] };
  const log = (label, data) => out.steps.push({ label, ...data });

  // 1. Watch page → visitorData + client version.
  let visitorData = '';
  let cv = '2.20261222.00.00';
  let apiKey = WEB_KEY;
  try {
    const res = await fetch(`https://www.youtube.com/watch?v=${videoId}&hl=en`, {
      headers: { 'User-Agent': CHROME_UA, 'Accept-Language': 'en-US,en;q=0.9', Cookie: COOKIE },
      signal: AbortSignal.timeout(15000),
    });
    const html = await res.text();
    visitorData = html.match(/"visitorData":"([^"]+)"/)?.[1] ?? '';
    cv = html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/)?.[1] ?? cv;
    apiKey = html.match(/"INNERTUBE_API_KEY":"([^"]+)"/)?.[1] ?? apiKey;
    log('watch', { status: res.status, len: html.length, visitorLen: visitorData.length, cv, hasKey: Boolean(apiKey) });
  } catch (e) {
    log('watch', { error: String(e.message).slice(0, 80) });
  }

  // 2. Mint a PoToken from this server (if possible).
  let poToken = '';
  try {
    poToken = await mintToken(videoId, visitorData);
    log('pot', { ok: true, len: poToken.length });
  } catch (e) {
    log('pot', { ok: false, error: String(e.message).slice(0, 100) });
  }

  const clients = [
    {
      name: 'VISIONOS',
      id: '101',
      key: IOS_KEY,
      ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15',
      client: {
        clientName: 'VISIONOS',
        clientVersion: '1.02',
        deviceMake: 'Apple',
        platform: 'MOBILE',
        osName: 'visionOS',
        osVersion: '26.5.23O471',
        deviceModel: 'RealityDevice17,1',
      },
    },
    {
      name: 'VISIONOS-webkey',
      id: '101',
      key: apiKey,
      ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15',
      client: {
        clientName: 'VISIONOS',
        clientVersion: '1.02',
        deviceMake: 'Apple',
        platform: 'MOBILE',
        osName: 'visionOS',
        osVersion: '26.5.23O471',
        deviceModel: 'RealityDevice17,1',
      },
    },
    {
      name: 'ANDROID_VR',
      id: '28',
      key: WEB_KEY,
      ua: 'com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip',
      client: {
        clientName: 'ANDROID_VR',
        clientVersion: '1.65.10',
        deviceMake: 'Oculus',
        deviceModel: 'Quest 3',
        osName: 'Android',
        osVersion: '12L',
        androidSdkVersion: 32,
      },
    },
    {
      name: 'IOS',
      id: '5',
      key: IOS_KEY,
      ua: 'com.google.ios.youtube/21.26.4 (iPhone16,2; U; CPU iOS 18_1_0 like Mac OS X;)',
      client: {
        clientName: 'IOS',
        clientVersion: '21.26.4',
        deviceMake: 'Apple',
        deviceModel: 'iPhone16,2',
        osName: 'iPhone',
        osVersion: '18.1.0.22B83',
      },
    },
    {
      name: 'TVHTML5_PS4',
      id: '7',
      key: WEB_KEY,
      ua: 'Mozilla/5.0 (PlayStation; PlayStation 4/12.00) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Safari/605.1.15',
      client: { clientName: 'TVHTML5', clientVersion: '7.20250319.10.00' },
    },
    {
      name: 'TV_SIMPLY_PS4',
      id: '85',
      key: WEB_KEY,
      ua: 'Mozilla/5.0 (PlayStation; PlayStation 4/12.02) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.4 Safari/605.1.15',
      client: { clientName: 'TVHTML5_SIMPLY_EMBEDDED_PLAYER', clientVersion: '2.0' },
    },
    {
      name: 'WEB_EMBEDDED',
      id: '56',
      key: apiKey,
      ua: CHROME_UA,
      client: { clientName: 'WEB_EMBEDDED_PLAYER', clientVersion: cv },
    },
    {
      name: 'WEB',
      id: '1',
      key: apiKey,
      ua: CHROME_UA,
      client: { clientName: 'WEB', clientVersion: cv },
    },
  ];

  for (const c of clients) {
    const started = Date.now();
    try {
      const client = { ...c.client, hl: 'en', gl: 'US', ...(visitorData ? { visitorData } : {}) };
      const withPot = c.name !== 'VISIONOS-webkey';
      const body = {
        context: { client },
        videoId,
        contentCheckOk: true,
        racyCheckOk: true,
        ...(poToken && withPot ? { serviceIntegrityDimensions: { poToken } } : {}),
      };
      const headers = {
        'Content-Type': 'application/json',
        'User-Agent': c.ua,
        'X-Youtube-Client-Name': c.id,
        'X-Youtube-Client-Version': c.client.clientVersion,
        'X-Goog-Api-Format-Version': '2',
        Origin: 'https://www.youtube.com',
        Referer: `https://www.youtube.com/watch?v=${videoId}`,
        ...(visitorData ? { 'X-Goog-Visitor-Id': visitorData } : {}),
      };
      const res = await fetch(
        `https://www.youtube.com/youtubei/v1/player?key=${c.key}&prettyPrint=false`,
        { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) },
      );
      const txt = await res.text();
      let j = null;
      try {
        j = JSON.parse(txt);
      } catch {}
      const tracks = j?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
      const entry = {
        status: res.status,
        playability: j?.playabilityStatus?.status ?? null,
        reason: String(j?.playabilityStatus?.reason ?? txt.slice(0, 70)).replace(/\s+/g, ' ').slice(0, 70),
        title: String(j?.videoDetails?.title ?? '').slice(0, 30),
        tracks: Array.isArray(tracks) ? tracks.length : 0,
        ms: Date.now() - started,
      };
      if (Array.isArray(tracks) && tracks.length) {
        const track = tracks.find((t) => t.languageCode === 'en') ?? tracks[0];
        entry.pick = `${track.languageCode}/${track.kind || 'manual'} ${track.name?.simpleText || ''}`.trim();
        entry.trackUrl = track.baseUrl.slice(0, 80);
        for (const [label, pot] of [['withPot', poToken], ['noPot', '']]) {
          if (!pot && label === 'withPot') continue;
          try {
            const url = new URL(track.baseUrl);
            url.searchParams.set('fmt', 'json3');
            if (pot) {
              url.searchParams.set('pot', pot);
              url.searchParams.set('c', 'WEB');
            }
            const cap = await fetch(url.toString(), {
              headers: { 'User-Agent': c.ua, Origin: 'https://www.youtube.com', Referer: `https://www.youtube.com/watch?v=${videoId}` },
              signal: AbortSignal.timeout(20000),
            });
            const capBody = await cap.text();
            let segs = 0;
            try {
              segs = (JSON.parse(capBody).events ?? []).length;
            } catch {}
            entry[label] = `HTTP ${cap.status} len=${capBody.length} events=${segs}`;
          } catch (e) {
            entry[label] = `ERR ${String(e.message).slice(0, 50)}`;
          }
        }
      }
      log(c.name, entry);
    } catch (e) {
      log(c.name, { error: String(e.message).slice(0, 90), ms: Date.now() - started });
    }
  }
  return out;
}
