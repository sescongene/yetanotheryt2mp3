import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { mkdir, readdir, rm, realpath, stat } from 'node:fs/promises';
import { AppError, safeFilename } from './validation.js';
import { friendlyError } from './process.js';

const activeStates = ['fetching', 'downloading', 'processing'];
export class JobManager {
  constructor({ root, convert, maxQueue = 10, timeoutMs = 3600000, ttlMs = 3600000, now = Date.now }) {
    Object.assign(this, { root: path.resolve(root), convert, maxQueue, timeoutMs, ttlMs, now });
    this.jobs = new Map(); this.queue = []; this.active = null; this.stopping = false;
  }
  async init() {
    await mkdir(this.root, { recursive: true });
    // Only remove our UUID directories; never recursively delete an arbitrary configured root.
    for (const entry of await readdir(this.root)) {
      if (/^job-[a-f0-9-]{36}$/.test(entry)) await rm(path.join(this.root, entry), { recursive: true, force: true });
    }
    this.timer = setInterval(() => this.cleanup().catch(error => console.error('Cleanup failed:', error.message)), 30000);
    this.timer.unref();
    return this;
  }
  add(input) {
    if (this.stopping) throw new AppError('The server is restarting. Try again shortly.', 503);
    if (this.active && this.queue.length >= this.maxQueue) throw new AppError('The conversion queue is full. Try again shortly.', 429);
    const id = randomUUID();
    const job = { ...input, id, status: 'queued', progress: null, createdAt: this.now(), directory: path.join(this.root, `job-${id}`), readers: 0 };
    this.jobs.set(id, job); this.queue.push(job); this.drain();
    return this.view(job);
  }
  get(id) {
    const job = this.jobs.get(id);
    if (!job) throw new AppError('This conversion was not found. Start a new one.', 404);
    return job;
  }
  view(job) {
    return {
      id: job.id, status: job.status, progress: job.progress, format: job.format, quality: job.quality,
      title: job.title || null, metadata: job.metadata || null, error: job.error || null,
      queuePosition: job.status === 'queued' ? this.queue.indexOf(job) + 1 : null,
      createdAt: job.createdAt, expiresAt: job.expiresAt || null, size: job.size || null,
      downloadUrl: job.status === 'completed' ? `/api/jobs/${job.id}/download` : null
    };
  }
  drain() {
    if (this.active || this.stopping || !this.queue.length) return;
    const job = this.queue.shift();
    this.active = job; job.status = 'fetching'; job.controller = new AbortController();
    job.running = this.execute(job);
  }
  async execute(job) {
    const timer = setTimeout(() => {
      job.timedOut = true; job.controller.abort(new Error('Conversion timed out.'));
    }, this.timeoutMs);
    timer.unref();
    try {
      await mkdir(job.directory, { recursive: true });
      if (job.controller.signal.aborted) throw job.controller.signal.reason;
      const result = await this.convert(job, {
        signal: job.controller.signal,
        update: values => { if (!job.controller.signal.aborted) Object.assign(job, values); }
      });
      if (job.controller.signal.aborted) throw job.controller.signal.reason;
      // Keep the download boundary safe even if a converter returns a bad path.
      const file = await realpath(result.file);
      if (path.dirname(file) !== await realpath(job.directory) || !(await stat(file)).isFile()) throw new Error('Invalid output path.');
      Object.assign(job, result, { file, status: 'completed', progress: 100, expiresAt: this.now() + this.ttlMs });
    } catch (error) {
      job.status = job.timedOut ? 'failed' : job.controller.signal.aborted ? 'cancelled' : 'failed';
      job.error = job.timedOut ? 'Conversion exceeded the time limit. Try a shorter video.' : job.status === 'cancelled' ? null : error instanceof AppError ? error.message : friendlyError(error);
      if (job.status === 'failed') console.error(`Job ${job.id} failed:`, error.message.slice(-2000));
      await rm(job.directory, { recursive: true, force: true }).catch(error => console.error('Job cleanup failed:', error.message));
    } finally {
      clearTimeout(timer); job.finishedAt = this.now(); this.active = null; this.drain();
    }
  }
  async cancel(id) {
    const job = this.get(id);
    if (job.status === 'queued') {
      this.queue = this.queue.filter(item => item !== job); job.status = 'cancelled'; job.finishedAt = this.now();
    } else if (activeStates.includes(job.status)) {
      job.controller.abort(new Error('Cancelled.')); await job.running;
    } else if (!['cancelled', 'failed', 'expired'].includes(job.status)) throw new AppError('This conversion has already finished.', 409);
    return this.view(job);
  }
  async cleanup() {
    for (const job of this.jobs.values()) {
      if (job.status === 'completed' && this.now() >= job.expiresAt && job.readers === 0) {
        await rm(job.directory, { recursive: true, force: true });
        job.status = 'expired'; job.finishedAt = this.now();
      } else if (['failed', 'cancelled', 'expired'].includes(job.status) && this.now() - job.finishedAt >= this.ttlMs) this.jobs.delete(job.id);
    }
  }
  async download(id) {
    const job = this.get(id);
    if (job.status === 'expired' || (job.expiresAt && this.now() >= job.expiresAt)) throw new AppError('This file expired. Convert the video again.', 410);
    if (job.status !== 'completed') throw new AppError('This conversion is not ready to download.', 409);
    job.readers++;
    try {
      const file = await realpath(job.file);
      if (path.dirname(file) !== await realpath(job.directory)) throw new Error('Invalid file path.');
      return { job, file, filename: safeFilename(job.title, job.format) };
    } catch (error) { job.readers--; throw error; }
  }
  async close() {
    this.stopping = true; clearInterval(this.timer);
    for (const job of [...this.queue]) await this.cancel(job.id);
    if (this.active) await this.cancel(this.active.id);
  }
}
