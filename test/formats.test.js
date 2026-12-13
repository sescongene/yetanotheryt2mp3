import test from 'node:test';
import assert from 'node:assert/strict';
import { videoQualities } from '../src/formats.js';

const video = (width, height, extra = {}) => ({ width, height, vcodec: 'h264', url: 'https://example.test/media', ...extra });
test('reports actual available resolutions including 240p and 480p, deduplicated and sorted', () => {
  assert.deepEqual(videoQualities([
    video(854, 480), video(256, 144), video(640, 360), video(320, 240),
    video(854, 480, { vcodec: 'vp9' })
  ]), [144, 240, 360, 480]);
  assert.deepEqual(videoQualities([video(320, 240)]), [240]);
});
test('ignores audio-only, storyboards, DRM, undownloadable and incomplete formats', () => {
  assert.deepEqual(videoQualities([
    video(320, 240), video(1920, 1080, { has_drm: true }), video(3840, 2160, { vcodec: 'none' }),
    video(160, 90, { vcodec: 'images' }), video(160, 90, { protocol: 'mhtml' }),
    video(1280, 720, { url: undefined }), video(1280, null), video(null, 720),
    video(-640, 480), null
  ]), [240]);
  assert.deepEqual(videoQualities(null), []);
});
test('supports portrait, square, high-resolution and non-preset dimensions without inventing qualities', () => {
  assert.deepEqual(videoQualities([video(1080, 1920), video(480, 854), video(720, 720), video(3840, 2160), video(480, 270)]), [270, 480, 720, 1080, 2160]);
});
