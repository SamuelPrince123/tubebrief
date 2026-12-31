/**
 * End-to-end smoke test: boots the real server on an ephemeral port and runs
 * a handful of live requests through /api/transcript, /api/health and static files.
 *
 * Usage: npm run smoke
 * Requires internet access to YouTube. Videos are public and have captions.
 */

import assert from 'node:assert/strict';
import { createApp } from '../server/index.mjs';

const GOOD_VIDEOS = [
  { id: 'jNQXAC9IVRw', expect: /zoo|elephant|trunk/i },
  { id: '8S0FDjFBj8o', expect: /.+/ },
];

const server = createApp({
  rateLimit: { enabled: false },
  log: () => {},
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const base = `http://127.0.0.1:${port}`;
let failures = 0;

function step(name) {
  process.stdout.write(`• ${name} … `);
}
function ok(detail = '') {
  console.log(`ok${detail ? ` (${detail})` : ''}`);
}
function fail(error) {
  failures += 1;
  console.log(`FAILED\n   ${error?.message || error}`);
}

async function post(url) {
  const response = await fetch(`${base}/api/transcript`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url }),
  });
  const data = await response.json().catch(() => null);
  return { response, data };
}

try {
  step('GET /api/health');
  {
    const response = await fetch(`${base}/api/health`);
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.equal(data.ok, true);
    assert.equal(data.service, 'tubebrief');
    ok(`v${data.version}`);
  }

  step('GET / (static frontend)');
  {
    const response = await fetch(`${base}/`);
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/html/);
    assert.match(html, /TubeBrief/);
    assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>[\s\S]*?\S[\s\S]*?<\/script>/i.test(html), 'inline script found');
    assert.ok(!/\son[a-z]+\s*=/i.test(html), 'inline event handler found');
    assert.match(response.headers.get('content-security-policy') || '', /default-src 'self'/);
    ok(`${html.length} bytes`);
  }

  step('static assets are served with correct types');
  {
    for (const [file, type] of [
      ['/styles.css', /text\/css/],
      ['/results.css', /text\/css/],
      ['/js/app.js', /javascript/],
      ['/favicon.svg', /image\/svg\+xml/],
      ['/robots.txt', /text\/plain/],
    ]) {
      const response = await fetch(`${base}${file}`);
      assert.equal(response.status, 200, file);
      assert.match(response.headers.get('content-type'), type, file);
    }
    ok('css, js, svg, txt');
  }

  step('missing files and path traversal are blocked');
  {
    for (const file of ['/nope.js', '/..%2fpackage.json', '/%2e%2e/server/index.mjs', '/.gitignore']) {
      const response = await fetch(`${base}${file}`);
      assert.ok([403, 404].includes(response.status), `${file} -> ${response.status}`);
    }
    ok('404 / 403');
  }

  step('invalid body returns a clean INVALID_URL error');
  {
    const { response, data } = await post('not a youtube link');
    assert.equal(response.status, 400);
    assert.equal(data.ok, false);
    assert.equal(data.error.code, 'INVALID_URL');
    ok(data.error.message);
  }

  step('unavailable video returns a clean error payload');
  {
    // Any well-formed error is acceptable, but a valid-looking ID that does not
    // exist should normally map to VIDEO_UNAVAILABLE.
    const { response, data } = await post('https://www.youtube.com/watch?v=aaaaaaaaaaa');
    assert.equal(response.ok, false);
    assert.equal(data.ok, false);
    assert.equal(typeof data.error.code, 'string');
    assert.equal(typeof data.error.message, 'string');
    assert.ok(response.status >= 400 && response.status < 500, `status ${response.status}`);
    ok(`HTTP ${response.status} ${data.error.code}`);
  }

  for (const video of GOOD_VIDEOS) {
    step(`POST /api/transcript for https://youtu.be/${video.id}`);
    try {
      const startedAt = Date.now();
      const { response, data } = await post(`https://youtu.be/${video.id}`);
      if (!response.ok || !data?.ok) {
        throw new Error(`${response.status} ${data?.error?.code || ''} — ${data?.error?.message || 'no body'}`);
      }
      assert.equal(data.video.id, video.id);
      assert.ok(data.video.title.length > 0);
      assert.ok(data.video.author.length > 0);
      assert.ok(data.transcript.segments.length > 3, 'expected several caption cues');
      assert.ok(data.transcript.text.length > 40);
      assert.match(data.transcript.text, video.expect);
      assert.ok(data.transcript.segments.every((s) => typeof s.start === 'number' && typeof s.text === 'string'));
      const first = data.transcript.segments[0];
      assert.ok(!/&(?:#\d+|amp|quot|#x[0-9a-f]+);/i.test(first.text), `undecoded entity in: ${first.text}`);
      ok(
        `"${data.video.title.slice(0, 42)}" · ${data.transcript.segments.length} cues · ${data.transcript.wordCount} words · ${data.transcript.language} ${data.transcript.kind} · ${Date.now() - startedAt}ms`,
      );
    } catch (error) {
      fail(error);
    }
  }
} finally {
  server.close();
}

if (failures > 0) {
  console.error(`\n${failures} smoke step${failures === 1 ? '' : 's'} failed.`);
  process.exit(1);
}
console.log('\nAll smoke checks passed.');
