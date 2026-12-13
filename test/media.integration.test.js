import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises';
import { run } from '../src/process.js';

test('real FFmpeg preserves selected source resolution, handles portrait video, and honors MP3 bitrates', { skip: process.env.RUN_MEDIA_TESTS !== '1' }, async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wavedrop-media-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const fixture = path.join(root, 'fixture.webm');
  const portraitFixture = path.join(root, 'portrait.webm');
  await run('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=640x480:rate=15', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '1', '-c:v', 'libvpx-vp9', '-c:a', 'libopus', fixture]);
  await run('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=480x854:rate=15', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '1', '-c:v', 'libvpx-vp9', '-c:a', 'libopus', portraitFixture]);
  // Replace only the network downloader. Exercise the production conversion code and real FFmpeg.
  const downloader = path.join(root, 'fixture-downloader.mjs');
  await writeFile(downloader, `#!${process.execPath}
import { once } from 'node:events';
import { copyFile } from 'node:fs/promises';
const args = process.argv.slice(2);
const portrait = args.at(-1).includes('portrait');
if (args.includes('--skip-download')) {
  console.log(JSON.stringify({
    video: { title: 'Fixture video', duration: 1, channel: 'Test' },
    formats: [{ width: portrait ? 480 : 640, height: portrait ? 854 : 480, vcodec: 'vp9', url: 'https://example.test/video' }]
  }));
} else {
  const output = args[args.indexOf('-o') + 1].replace('%(ext)s', 'webm');
  await copyFile(portrait ? ${JSON.stringify(portraitFixture)} : ${JSON.stringify(fixture)}, output);
  if (output.includes('/mp4-480-false/')) {
    // Exceed the old 8 MiB cap before reporting the output file.
    const batch = '__PROGRESS__{"downloaded_bytes":50,"total_bytes_estimate":100}\\n'.repeat(1024);
    for (let i = 0; i < 150; i++) {
      if (!process.stdout.write(batch)) await once(process.stdout, 'drain');
    }
  }
  console.log('__PROGRESS__' + JSON.stringify({ downloaded_bytes: 100, total_bytes: 100 }));
  console.log('__FILE__' + JSON.stringify(output));
}
`, { mode: 0o755 });
  process.env.YT_DLP_PATH = downloader;
  const { convert, preview } = await import('../src/media.js');
  assert.deepEqual((await preview('https://example.test/video')).videoQualities, [480]);
  async function conversion(format, quality, portrait = false) {
    const directory = path.join(root, `${format}-${quality}-${portrait}`); await mkdir(directory);
    const updates = [];
    const result = await convert({ directory, url: portrait ? 'https://example.test/portrait' : 'https://example.test/video', format, quality }, { signal: new AbortController().signal, update: update => updates.push(update) });
    assert.ok(result.size > 0);
    assert.ok(updates.some(update => update.status === 'downloading'));
    if (format === 'mp4' && quality === 480 && !portrait) assert.ok(updates.some(update => update.progress === 50));
    assert.ok(updates.some(update => update.progress === 100));
    assert.ok(updates.some(update => update.status === 'processing'));
    return JSON.parse(await run('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', result.file])).streams;
  }
  const streams = await conversion('mp4', 480);
  const video = streams.find(stream => stream.codec_type === 'video');
  assert.equal(video.codec_name, 'h264'); assert.equal(video.pix_fmt, 'yuv420p');
  assert.equal(video.height, 480); assert.equal(video.width, 640);
  assert.equal(streams.find(stream => stream.codec_type === 'audio').codec_name, 'aac');
  const portrait = (await conversion('mp4', 480, true)).find(stream => stream.codec_type === 'video');
  assert.equal(portrait.width, 480); assert.equal(portrait.height, 854);
  assert.equal((await conversion('mp4', null)).find(stream => stream.codec_type === 'video').height, 480);
  await assert.rejects(conversion('mp4', 720), /resolution is not available/);
  for (const bitrate of [128, 192, 320]) {
    const audio = await conversion('mp3', bitrate);
    assert.equal(audio.length, 1); assert.equal(audio[0].codec_name, 'mp3');
    assert.equal(Number(audio[0].bit_rate), bitrate * 1000);
  }
});

test('real yt-dlp selector chooses exactly the advertised landscape or portrait resolution', { skip: process.env.RUN_MEDIA_TESTS !== '1' }, async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wavedrop-selector-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { videoSelector } = await import('../src/formats.js');
  const file = path.join(root, 'video.info.json');
  const formats = [
    { format_id: 'audio', ext: 'm4a', vcodec: 'none', acodec: 'aac', url: 'https://example.test/audio.m4a' },
    ...[[320, 240], [854, 480], [1280, 720]].map(([width, height]) => ({ format_id: `video-${height}`, width, height, ext: 'mp4', vcodec: 'h264', acodec: 'none', url: `https://example.test/${height}.mp4` }))
  ];
  async function selected(available, quality) {
    await writeFile(file, JSON.stringify({ id: 'fixture', title: 'Fixture', extractor: 'generic', webpage_url: 'https://example.test', formats: available }));
    return (await run('yt-dlp', ['--ignore-config', '--skip-download', '--print', 'format_id', '--load-info-json', file, '-f', videoSelector(quality)])).trim();
  }
  assert.equal(await selected(formats, 480), 'video-480+audio');
  const portrait = formats.map(format => format.width ? { ...format, width: format.height, height: format.width } : format);
  assert.equal(await selected(portrait, 480), 'video-480+audio');
  await assert.rejects(selected(formats, 360), /not available/);
  const combined = [{ format_id: 'combined', width: 640, height: 480, ext: 'mp4', vcodec: 'h264', acodec: 'aac', url: 'https://example.test/combined.mp4' }];
  assert.equal(await selected(combined, 480), 'combined');
});
