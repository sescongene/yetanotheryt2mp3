import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { JobManager } from '../src/jobs.js';

async function setup(t, ready = true) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wavedrop-api-'));
  const manager = await new JobManager({ root, convert: async job => {
    const file = path.join(job.directory, 'output.mp3'); await writeFile(file, 'test audio');
    return { file, title: 'Test / song', size: 10 };
  } }).init();
  const app = createApp({ manager, preview: async () => ({ title: '<script>test</script>', duration: 10, videoQualities: [144, 240, 360, 480] }), health: { ready, dependencies: {} } });
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { app.locals.abortPreviews(); await manager.close(); await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }); await rm(root, { recursive: true, force: true }); });
  return { manager, base: `http://127.0.0.1:${server.address().port}` };
}
const request = body => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const url = 'https://youtu.be/BaW_jenozKc';
test('API covers preview, conversion, progress and an attachment download', async t => {
  const { base, manager } = await setup(t);
  assert.equal((await fetch(`${base}/api/health`)).status, 200);
  const preview = await fetch(`${base}/api/preview`, request({ url }));
  const metadata = await preview.json();
  assert.equal(metadata.title, '<script>test</script>');
  assert.deepEqual(metadata.videoQualities, [144, 240, 360, 480]);
  const response = await fetch(`${base}/api/jobs`, request({ url, format: 'mp3', quality: 192 }));
  assert.equal(response.status, 202); const job = await response.json();
  await manager.get(job.id).running;
  const status = await (await fetch(`${base}/api/jobs/${job.id}`)).json();
  assert.equal(status.status, 'completed');
  assert.equal(Object.hasOwn(status, 'directory'), false); assert.equal(Object.hasOwn(status, 'file'), false);
  const download = await fetch(base + status.downloadUrl);
  assert.equal(await download.text(), 'test audio');
  assert.match(download.headers.get('content-disposition'), /attachment; filename="Test song.mp3"/);
  assert.equal(manager.get(job.id).readers, 0);
});
test('invalid requests, cross-origin requests, unknown jobs and missing tools fail clearly', async t => {
  const { base } = await setup(t);
  assert.equal((await fetch(`${base}/api/jobs`, request({ url: 'https://evil.test', format: 'mp3' }))).status, 400);
  assert.equal((await fetch(`${base}/api/jobs`, { ...request({ url, format: 'mp3' }), headers: { 'Content-Type': 'application/json', Origin: 'https://evil.test' } })).status, 403);
  assert.equal((await fetch(`${base}/api/jobs/unknown/download`)).status, 404);
  assert.equal((await fetch(`${base}/api/nope`)).status, 404);
  assert.equal((await fetch(`${base}/api/jobs`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{broken' })).status, 400);
  const unavailable = await setup(t, false);
  assert.equal((await fetch(`${unavailable.base}/api/health`)).status, 503);
  assert.equal((await fetch(`${unavailable.base}/api/jobs`, request({ url, format: 'mp3' }))).status, 503);
});
test('serves the UI with a policy that permits HTTP LAN access and thumbnails', async t => {
  const { base } = await setup(t);
  const page = await fetch(base);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /WaveDrop/);
  assert.doesNotMatch(page.headers.get('content-security-policy'), /upgrade-insecure-requests/);
  assert.match(page.headers.get('content-security-policy'), /i.ytimg.com/);
  assert.equal((await fetch(`${base}/app.js`)).status, 200);
});
