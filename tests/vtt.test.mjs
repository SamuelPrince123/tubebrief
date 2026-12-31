import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTranscript,
  decodeEntities,
  normalizeCaptionTracks,
  parseTimestamp,
  parseVtt,
  pickCaptionTrack,
} from '../public/js/vtt.js';

test('parseTimestamp handles mm:ss, hh:mm:ss and comma decimals', () => {
  assert.equal(parseTimestamp('00:19'), 19);
  assert.equal(parseTimestamp('01:02:03.500'), 3723.5);
  assert.equal(parseTimestamp('00:00:01,250'), 1.25);
  assert.equal(parseTimestamp('nope'), null);
});

test('decodeEntities decodes named and numeric entities', () => {
  assert.equal(decodeEntities('Tom &amp; Jerry &#39;90 &#x2014; ok&nbsp;!'), 'Tom & Jerry \'90 — ok !');
});

test('parseVtt joins plain multi-line manual cues', () => {
  const vtt = `WEBVTT
Kind: captions
Language: en

00:00:01.200 --> 00:00:03.360
All right, so here we are, in front of the
elephants

00:00:05.318 --> 00:00:07.974
the cool thing about these guys is that they
have really long trunks
`;
  const segments = parseVtt(vtt);
  assert.equal(segments.length, 2);
  assert.deepEqual(segments[0], {
    start: 1.2,
    duration: 2.16,
    text: 'All right, so here we are, in front of the elephants',
  });
  assert.equal(segments[1].text, 'the cool thing about these guys is that they have really long trunks');
  assert.ok(Math.abs(segments[1].start - 5.318) < 1e-9);
});

test('parseVtt cleans rolling auto-generated captions without duplicates', () => {
  const vtt = `WEBVTT
Kind: captions
Language: en

00:00:19.560 --> 00:00:21.950
 
Hear<00:00:19.720><c> that?</c>

00:00:21.950 --> 00:00:21.960
Hear that?
 

00:00:21.960 --> 00:00:24.830
Hear that?
That's<00:00:22.960><c> nothing.</c>

00:00:24.830 --> 00:00:24.840
That's nothing.
 

00:00:24.840 --> 00:00:27.310
That's nothing.
Which<00:00:25.040><c> is</c><00:00:25.240><c> what</c><00:00:25.600><c> I,</c>

00:00:27.310 --> 00:00:27.320
Which is what I,
 

00:00:27.320 --> 00:00:28.510
Which is what I,
conference,

00:00:28.510 --> 00:00:28.520
conference,
 

00:00:28.520 --> 00:00:30.390
conference,
have<00:00:28.720><c> for</c><00:00:28.840><c> you</c> all.</c>
`;
  const segments = parseVtt(vtt);
  assert.deepEqual(
    segments.map((segment) => segment.text),
    ['Hear that?', "That's nothing.", 'Which is what I,', 'conference,', 'have for you all.'],
  );
  assert.ok(Math.abs(segments[0].start - 19.56) < 1e-9);
  assert.ok(Math.abs(segments[1].start - 21.96) < 1e-9);
  assert.ok(Math.abs(segments[2].start - 24.84) < 1e-9);
  assert.ok(Math.abs(segments[3].start - 27.32) < 1e-9);
  assert.ok(segments.every((segment) => segment.duration > 0));
});

test('parseVtt detects rolling auto-generated captions even without inline timestamps', () => {
  const vtt = `WEBVTT

00:00:01.000 --> 00:00:03.000
First line
Second line

00:00:03.000 --> 00:00:03.010
Second line

00:00:03.010 --> 00:00:05.000
Second line
Third line

00:00:05.000 --> 00:00:05.010
Third line

00:00:05.010 --> 00:00:07.000
Third line
Fourth line
`;
  const segments = parseVtt(vtt);
  assert.deepEqual(
    segments.map((segment) => segment.text),
    ['Second line', 'Third line', 'Fourth line'],
  );
});

test('parseVtt ignores styling blocks, cue ids and empty cues', () => {
  const vtt = `WEBVTT

STYLE
::cue { color: yellow }

NOTE this is a comment

cue-1
00:01.000 --> 00:02.000 align:start position:0%
<v Speaker>Hello &amp; welcome</v>

00:02.500 --> 00:03.000
<00:02.500>
`;
  const segments = parseVtt(vtt);
  assert.deepEqual(segments, [{ start: 1, duration: 1, text: 'Hello & welcome' }]);
});

test('normalizeCaptionTracks accepts snake_case and camelCase entries', () => {
  const tracks = normalizeCaptionTracks([
    { label: 'English', language_code: 'en', url: '/api/v1/captions/x?label=English' },
    { label: 'English (auto-generated)', languageCode: 'en', url: '/api/v1/captions/x?label=English+%28auto-generated%29' },
    { label: 'German', language_code: 'de' },
    null,
  ]);
  assert.equal(tracks.length, 3);
  assert.equal(tracks[0].isAuto, false);
  assert.equal(tracks[1].isAuto, true);
  assert.equal(tracks[1].languageCode, 'en');
  assert.equal(tracks[2].label, 'German');
  assert.equal(tracks[2].url, '');
});

test('pickCaptionTrack prefers manual captions, English by default', () => {
  const tracks = normalizeCaptionTracks([
    { label: 'English (auto-generated)', language_code: 'en', url: '/x' },
    { label: 'German', language_code: 'de', url: '/de' },
    { label: 'English', language_code: 'en', url: '/en' },
  ]);
  assert.equal(pickCaptionTrack(tracks).label, 'English');
  assert.equal(pickCaptionTrack(tracks, 'de').label, 'German');
  assert.equal(pickCaptionTrack([]), null);
});

test('pickCaptionTrack falls back to auto-generated when it is the only track', () => {
  const tracks = normalizeCaptionTracks([
    { label: 'English (auto-generated)', language_code: 'en', url: '/en-auto' },
  ]);
  assert.equal(pickCaptionTrack(tracks).label, 'English (auto-generated)');
});

test('buildTranscript computes text, counts and track metadata', () => {
  const track = { label: 'English (auto-generated)', languageCode: 'en', isAuto: true };
  const transcript = buildTranscript(track, [
    { start: 0, duration: 2, text: "Don't stop" },
    { start: 2, duration: 2, text: 'believing — 42 times!' },
  ]);
  assert.equal(transcript.text, "Don't stop believing — 42 times!");
  assert.equal(transcript.wordCount, 5);
  assert.equal(transcript.charCount, transcript.text.length);
  assert.equal(transcript.kind, 'auto-generated');
  assert.equal(transcript.languageName, 'English (auto-generated)');
  assert.equal(transcript.translated, false);
});
