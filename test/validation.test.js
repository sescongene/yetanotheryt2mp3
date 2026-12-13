import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeUrl, validateJob, safeFilename } from '../src/validation.js';

const id = 'BaW_jenozKc';
test('normalizes YouTube links to a single video and removes playlist/extra arguments', () => {
  for (const url of [
    `https://www.youtube.com/watch?v=${id}&list=PL123&index=2`,
    `https://youtu.be/${id}?t=12`, `https://youtube.com/shorts/${id}`,
    `http://m.youtube.com/watch?v=${id}`, `https://youtube.com/embed/${id}`,
    `https://music.youtube.com/watch?v=${id}`, `https://www.youtube.com/live/${id}`
  ]) assert.equal(normalizeUrl(url), `https://www.youtube.com/watch?v=${id}`);
});
test('rejects playlist-only, non-YouTube, credentialed, port and malformed inputs', () => {
  for (const url of [undefined, null, 3, '', 'not a URL', 'https://youtube.com/playlist?list=PL123',
    `https://youtube.com.evil.test/watch?v=${id}`, `https://youtube.com@evil.test/watch?v=${id}`,
    `https://user@youtube.com/watch?v=${id}`, `https://youtube.com:1234/watch?v=${id}`,
    'file:///etc/passwd', 'https://127.0.0.1', 'https://youtube.com/watch?v=--help',
    `https://youtu.be/${id}/extra`, 'https://youtube.com/watch?v=abc']) assert.throws(() => normalizeUrl(url));
});
test('MP3 bitrates stay restricted and MP4 accepts actual numeric resolutions or automatic selection', () => {
  const url = `https://youtu.be/${id}`;
  assert.equal(validateJob({ url, format: 'mp3' }).quality, 192);
  assert.equal(validateJob({ url, format: 'mp4' }).quality, null);
  for (const format of ['mp3', 'mp4']) {
    const choices = format === 'mp3' ? [128, 192, 320] : [144, 240, 270, 360, 480, 720, 1080, 2160, 4320];
    for (const quality of choices) assert.equal(validateJob({ url, format, quality }).quality, quality);
  }
  for (const [format, quality] of [['mp3', '192'], ['mp3', 1080], ['mp4', '480'], ['mp4', 0], ['mp4', -480], ['mp4', 480.5], ['mp4', 10000], ['__proto__', 1], ['avi', 720]]) {
    assert.throws(() => validateJob({ url, format, quality }));
  }
});
test('filenames cannot contain paths, control characters or dangerous punctuation', () => {
  assert.equal(safeFilename('../../My: song?\n', 'mp3'), 'My song.mp3');
  assert.equal(safeFilename('...', 'mp4'), 'YouTube download.mp4');
  assert.equal(safeFilename('音楽 test', 'mp3'), '音楽 test.mp3');
});
