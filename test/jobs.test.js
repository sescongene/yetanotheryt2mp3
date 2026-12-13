import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, writeFile, access, rm, mkdir } from 'node:fs/promises';
import { JobManager } from '../src/jobs.js';

const input = { url: 'https://www.youtube.com/watch?v=BaW_jenozKc', format: 'mp3', quality: 192 };
async function output(job) {
  const file = path.join(job.directory, 'output.mp3'); await writeFile(file, 'audio fixture');
  return { file, size: 13, title: 'Fixture song' };
}
async function setup(t, options = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wavedrop-test-'));
  const manager = await new JobManager({ root, convert: output, ...options }).init();
  t.after(async () => { await manager.close(); await rm(root, { recursive: true, force: true }); });
  return manager;
}
function gateConverter() {
  const pending = [];
  const convert = (job, { signal }) => new Promise((resolve, reject) => {
    pending.push(async () => resolve(await output(job)));
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  return { pending, convert };
}
const tick = () => new Promise(resolve => setImmediate(resolve));
async function until(predicate) {
  for (let i = 0; i < 1000; i++) { if (predicate()) return; await tick(); }
  assert.fail('Expected state was not reached.');
}

test('one active job, bounded FIFO queue, queued cancellation and saturation', async t => {
  const gate = gateConverter(); const manager = await setup(t, { convert: gate.convert, maxQueue: 2 });
  const first = manager.add(input), second = manager.add(input), third = manager.add(input);
  assert.equal(manager.active.id, first.id);
  assert.equal(manager.view(manager.get(second.id)).queuePosition, 1);
  assert.equal(manager.view(manager.get(third.id)).queuePosition, 2);
  assert.throws(() => manager.add(input), error => error.status === 429);
  await manager.cancel(second.id);
  assert.equal(manager.get(second.id).status, 'cancelled');
  assert.equal(manager.view(manager.get(third.id)).queuePosition, 1);
  await until(() => gate.pending.length === 1); await gate.pending[0]();
  await until(() => gate.pending.length === 2);
  assert.equal(manager.active.id, third.id);
  assert.equal(manager.get(first.id).status, 'completed');
  await gate.pending[1](); await manager.get(third.id).running;
});
test('active cancellation removes files and advances the queue', async t => {
  const gate = gateConverter(); const manager = await setup(t, { convert: gate.convert });
  const first = manager.add(input), second = manager.add(input);
  await until(() => gate.pending.length === 1);
  await writeFile(path.join(manager.get(first.id).directory, 'partial'), 'partial');
  await manager.cancel(first.id);
  assert.equal(manager.get(first.id).status, 'cancelled');
  await assert.rejects(access(manager.get(first.id).directory));
  assert.equal(manager.active.id, second.id);
});
test('a failed conversion is cleaned and does not stall later jobs', async t => {
  let count = 0;
  const manager = await setup(t, { convert: async job => {
    if (++count === 1) { await writeFile(path.join(job.directory, 'partial'), 'partial'); throw new Error('Video unavailable'); }
    return output(job);
  } });
  const first = manager.add(input), second = manager.add(input);
  await manager.get(first.id).running;
  await until(() => manager.get(second.id).running);
  await manager.get(second.id).running;
  assert.equal(manager.get(first.id).status, 'failed');
  assert.match(manager.get(first.id).error, /unavailable/);
  assert.equal(manager.get(second.id).status, 'completed');
  await assert.rejects(access(manager.get(first.id).directory));
});
test('expired files are unavailable and active downloads delay deletion', async t => {
  let clock = 1000;
  const manager = await setup(t, { now: () => clock, ttlMs: 100 });
  const job = manager.add(input); await manager.get(job.id).running;
  const download = await manager.download(job.id); assert.equal(download.filename, 'Fixture song.mp3');
  clock = 1200; await manager.cleanup();
  await access(download.file);
  await assert.rejects(manager.download(job.id), error => error.status === 410);
  download.job.readers--; await manager.cleanup();
  assert.equal(manager.get(job.id).status, 'expired');
  await assert.rejects(access(download.file));
  clock = 1400; await manager.cleanup();
  assert.throws(() => manager.get(job.id), error => error.status === 404);
});
test('rejects output outside the job directory and unknown download IDs', async t => {
  const manager = await setup(t, { convert: async job => {
    const file = path.join(path.dirname(job.directory), 'outside.mp3'); await writeFile(file, 'private'); return { file, size: 7 };
  } });
  const job = manager.add(input); await manager.get(job.id).running;
  assert.equal(manager.get(job.id).status, 'failed');
  await assert.rejects(manager.download('../../outside.mp3'), error => error.status === 404);
  await assert.rejects(manager.download(job.id), error => error.status === 409);
});
test('restart removes only owned temporary job directories', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wavedrop-restart-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const stale = path.join(root, 'job-00000000-0000-4000-8000-000000000000');
  await mkdir(stale); await writeFile(path.join(stale, 'partial'), 'stale');
  await writeFile(path.join(root, 'keep.txt'), 'unrelated');
  const manager = await new JobManager({ root, convert: output }).init(); t.after(() => manager.close());
  await assert.rejects(access(stale)); await access(path.join(root, 'keep.txt'));
  assert.equal(manager.jobs.size, 0);
});
test('timeout aborts the worker and marks the job as failed', async t => {
  const manager = await setup(t, { timeoutMs: 30, convert: async (job, { signal }) => {
    await new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      // A referenced timer keeps this synthetic worker alive like a real child process.
      const timer = setTimeout(resolve, 1000); signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
    });
    return output(job);
  } });
  const job = manager.add(input); await manager.get(job.id).running;
  assert.equal(manager.get(job.id).status, 'failed');
  assert.match(manager.get(job.id).error, /time limit/);
});
test('shutdown cancels active and queued jobs and refuses new work', async t => {
  const gate = gateConverter(); const manager = await setup(t, { convert: gate.convert });
  const first = manager.add(input), second = manager.add(input);
  await until(() => gate.pending.length === 1); await manager.close();
  assert.equal(manager.get(first.id).status, 'cancelled');
  assert.equal(manager.get(second.id).status, 'cancelled');
  assert.throws(() => manager.add(input), error => error.status === 503);
});
