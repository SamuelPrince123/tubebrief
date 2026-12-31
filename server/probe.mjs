/**
 * TEMPORARY diagnostic probe (removed after choosing a datacenter fallback).
 * Checks which Invidious instances answer from this server.
 */

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const INSTANCES = [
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
  'https://invidious.materialio.us',
  'https://invidious.protokolla.fi',
  'https://invidious.adminforge.de',
  'https://invidious.reallyaweso.me',
  'https://invidious.drgns.space',
  'https://iv.datura.network',
  'https://invidious.privacydev.net',
  'https://yt.artemislena.eu',
  'https://invidious.einfachzocken.eu',
  'https://inv.tokhmi.xyz',
];

async function getJson(url, timeout = 12000) {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(timeout),
    redirect: 'follow',
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, text, json };
}

async function probeInstance(base, videoId) {
  const started = Date.now();
  try {
    const r = await getJson(`${base}/api/v1/videos/${videoId}?fields=title,author,lengthSeconds,captions`);
    const caps = r.json?.captions;
    const out = {
      status: r.status,
      title: String(r.json?.title ?? '').slice(0, 24),
      caps: Array.isArray(caps) ? caps.length : -1,
      ms: Date.now() - started,
    };
    if (Array.isArray(caps) && caps.length) {
      const label = caps.find((c) => c.languageCode === 'en')?.label ?? caps[0].label;
      const vtt = await fetch(`${base}/api/v1/captions/${videoId}?label=${encodeURIComponent(label)}`, {
        headers: { 'User-Agent': UA },
        signal: AbortSignal.timeout(15000),
      });
      const body = await vtt.text();
      out.vtt = `HTTP ${vtt.status} len=${body.length} cues=${(body.match(/-->/g) ?? []).length}`;
    }
    return out;
  } catch (error) {
    return { error: String(error?.message || error).slice(0, 70), ms: Date.now() - started };
  }
}

export async function runProbe(videoId = 'jNQXAC9IVRw') {
  const results = await Promise.all(
    INSTANCES.map(async (base) => ({ base, ...(await probeInstance(base, videoId)) })),
  );
  return { videoId, at: new Date().toISOString(), results };
}
