import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseVideo,
  parseVideoId,
  extractLinks,
  formatTimestamp,
  canonicalWatchUrl,
} from '../public/js/links.js';

const ID = 'dQw4w9WgXcQ';

test('parseVideo understands the common YouTube URL shapes', () => {
  const cases = [
    `https://www.youtube.com/watch?v=${ID}`,
    `https://youtube.com/watch?v=${ID}&feature=share`,
    `https://m.youtube.com/watch?v=${ID}`,
    `https://music.youtube.com/watch?v=${ID}`,
    `https://youtu.be/${ID}`,
    `https://youtu.be/${ID}?si=abc123`,
    `https://www.youtube.com/shorts/${ID}`,
    `https://www.youtube.com/shorts/${ID}?feature=share`,
    `https://www.youtube.com/embed/${ID}`,
    `https://www.youtube.com/live/${ID}?si=xyz`,
    `https://www.youtube-nocookie.com/embed/${ID}`,
    `youtube.com/watch?v=${ID}`,
    `youtu.be/${ID}`,
    ID,
  ];
  for (const input of cases) {
    assert.equal(parseVideoId(input), ID, input);
  }
});

test('parseVideo reads start times in plain seconds and h/m/s form', () => {
  assert.equal(parseVideo(`https://youtu.be/${ID}?t=90`).startSeconds, 90);
  assert.equal(parseVideo(`https://www.youtube.com/watch?v=${ID}&t=1h2m3s`).startSeconds, 3723);
  assert.equal(parseVideo(`https://www.youtube.com/watch?v=${ID}&start=42`).startSeconds, 42);
  assert.equal(parseVideo(`https://www.youtube.com/live/${ID}?t=2m`).startSeconds, 120);
});

test('parseVideo rejects non-YouTube and malformed inputs', () => {
  const bad = [
    '',
    'not a url',
    'https://vimeo.com/123456',
    'https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ',
    'https://notyoutube.com/watch?v=dQw4w9WgXcQ',
    'https://www.youtube.com/watch?v=short',
    'https://www.youtube.com/playlist?list=PL1234567890',
    'https://www.youtube.com/@somechannel',
    'javascript:alert(1)',
    'dQw4w9WgXc!',
  ];
  for (const input of bad) {
    assert.equal(parseVideo(input), null, input);
  }
});

test('extractLinks handles a messy multi-link paste', () => {
  const input = `
    ${`https://www.youtube.com/watch?v=${ID}`}
    Check this one: https://youtu.be/aircAruvnKk?t=30, and also
    https://www.youtube.com/shorts/jNQXAC9IVRw
    https://www.youtube.com/watch?v=${ID}&t=5
    random words that are not a link
    https://vimeo.com/12345
    https://www.youtube.com/playlist?list=PL123
    https://www.youtube.com/watch?v=dQw4w9WgXcQ
  `;
  const result = extractLinks(input);

  assert.deepEqual(
    result.videos.map((v) => v.id),
    [ID, 'aircAruvnKk', 'jNQXAC9IVRw'],
  );
  assert.equal(result.videos[1].startSeconds, 30);
  assert.equal(result.videos[1].url, 'https://www.youtube.com/watch?v=aircAruvnKk&t=30s');
  assert.equal(result.duplicates, 2);
  assert.equal(result.invalid.length, 3);
  assert.match(result.invalid[0].raw, /random words/);
  assert.match(result.invalid[1].raw, /vimeo\.com/);
  assert.match(result.invalid[2].raw, /playlist/);
});

test('extractLinks handles empty input and bare IDs', () => {
  assert.deepEqual(extractLinks('   \n  '), { videos: [], invalid: [], duplicates: 0 });
  const result = extractLinks('dQw4w9WgXcQ\njNQXAC9IVRw');
  assert.equal(result.videos.length, 2);
  assert.equal(result.invalid.length, 0);
});

test('formatTimestamp and canonicalWatchUrl behave as expected', () => {
  assert.equal(formatTimestamp(0), '0:00');
  assert.equal(formatTimestamp(65), '1:05');
  assert.equal(formatTimestamp(3723), '1:02:03');
  assert.equal(canonicalWatchUrl(ID), `https://www.youtube.com/watch?v=${ID}`);
  assert.equal(canonicalWatchUrl(ID, 90), `https://www.youtube.com/watch?v=${ID}&t=90s`);
});
