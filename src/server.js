import path from 'node:path';
import { createApp } from './app.js';
import { JobManager } from './jobs.js';
import { convert, preview, dependencyHealth } from './media.js';

function setting(name, fallback, max = 10080) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < 1 || value > max) throw new Error(`${name} must be an integer between 1 and ${max}.`);
  return value;
}
const port = setting('PORT', 3000, 65535);
const health = await dependencyHealth();
const manager = await new JobManager({
  root: process.env.DATA_DIR || path.resolve('.data/jobs'), convert,
  maxQueue: setting('MAX_QUEUE', 10, 100),
  timeoutMs: setting('JOB_TIMEOUT_MINUTES', 60) * 60000,
  ttlMs: setting('FILE_TTL_MINUTES', 60) * 60000
}).init();
const app = createApp({ manager, preview, health });
const server = app.listen(port, process.env.HOST || '0.0.0.0', () => {
  console.log(`YouTube converter: http://localhost:${port}`);
  if (!health.ready) console.warn('Media dependencies are missing. Use Docker Compose or install yt-dlp, FFmpeg and FFprobe.');
});
let stopping = false;
async function shutdown() {
  if (stopping) return; stopping = true;
  const deadline = setTimeout(() => process.exit(1), 15000); deadline.unref();
  app.locals.abortPreviews();
  server.close();
  await manager.close();
  server.closeAllConnections();
  clearTimeout(deadline);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
