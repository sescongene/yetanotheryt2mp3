import express from 'express';
import helmet from 'helmet';
import { fileURLToPath } from 'node:url';
import { AppError, normalizeUrl, validateJob } from './validation.js';
import { friendlyError } from './process.js';

export function createApp({ manager, preview, health }) {
  const app = express();
  const previews = new Set();
  app.disable('x-powered-by');
  app.use(helmet({ contentSecurityPolicy: { directives: {
    'img-src': ["'self'", 'https://i.ytimg.com', 'https://img.ytimg.com'],
    'upgrade-insecure-requests': null
  } }, strictTransportSecurity: false, crossOriginOpenerPolicy: false }));
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.headers.origin) {
      let origin;
      try { origin = new URL(req.headers.origin); } catch { return next(new AppError('Invalid request origin.', 403)); }
      if (origin.host !== req.headers.host) return next(new AppError('Use this app directly to make requests.', 403));
    }
    next();
  });
  app.use(express.json({ limit: '8kb' }));
  app.get('/api/health', (req, res) => res.status(health.ready ? 200 : 503).json(health));
  app.post('/api/preview', async (req, res) => {
    const url = normalizeUrl(req.body?.url);
    if (!health.ready) throw new AppError('Conversion tools are not ready. Check server health.', 503);
    if (previews.size >= 2) throw new AppError('Video lookup is busy. Try again in a moment.', 429);
    const controller = new AbortController(); previews.add(controller);
    const timer = setTimeout(() => controller.abort(new Error('Lookup timed out.')), 45000);
    const disconnect = () => { if (!res.writableEnded) controller.abort(new Error('Browser disconnected.')); };
    res.on('close', disconnect);
    try { res.json(await preview(url, controller.signal)); }
    catch (error) { throw error instanceof AppError ? error : new AppError(friendlyError(error), 502); }
    finally { clearTimeout(timer); previews.delete(controller); res.off('close', disconnect); }
  });
  app.post('/api/jobs', (req, res) => {
    const input = validateJob(req.body);
    if (!health.ready) throw new AppError('Conversion tools are not ready. Check server health.', 503);
    res.status(202).json(manager.add(input));
  });
  app.get('/api/jobs/:id', (req, res) => res.json(manager.view(manager.get(req.params.id))));
  app.delete('/api/jobs/:id', async (req, res) => res.json(await manager.cancel(req.params.id)));
  app.get('/api/jobs/:id/download', async (req, res, next) => {
    const { job, file, filename } = await manager.download(req.params.id);
    let released = false;
    const release = () => { if (!released) { released = true; job.readers--; } };
    res.once('close', release);
    res.download(file, filename, { dotfiles: 'deny', acceptRanges: false }, error => {
      release();
      if (error) {
        if (res.headersSent) res.destroy();
        else next(new AppError('This file is no longer available. Convert the video again.', 410));
      }
    });
  });
  app.use('/api', (req, res) => res.status(404).json({ error: 'API endpoint not found.' }));
  app.use(express.static(fileURLToPath(new URL('../public', import.meta.url))));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const status = error.status || 500;
    res.status(status).json({ error: status === 500 ? 'The server could not complete this request.' : error.type === 'entity.parse.failed' ? 'Request body must be valid JSON.' : error.message });
  });
  app.locals.abortPreviews = () => { for (const controller of previews) controller.abort(new Error('Server shutting down.')); };
  return app;
}
