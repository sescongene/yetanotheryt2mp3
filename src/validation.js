export class AppError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

export function normalizeUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) throw new AppError('Paste a valid YouTube video URL.');
  let url;
  try { url = new URL(value.trim()); } catch { throw new AppError('Paste a complete YouTube URL, including https://.'); }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port) {
    throw new AppError('Use a standard YouTube video URL.');
  }
  const host = url.hostname.toLowerCase();
  let id;
  if (host === 'youtu.be') id = /^\/([\w-]{11})\/?$/.exec(url.pathname)?.[1];
  else if (['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com'].includes(host)) {
    if (url.pathname === '/watch') id = url.searchParams.get('v');
    else id = /^\/(?:shorts|embed|live)\/([\w-]{11})\/?$/.exec(url.pathname)?.[1];
  }
  if (!id || !/^[\w-]{11}$/.test(id)) throw new AppError('Use a link to one YouTube video. Playlist-only links are not supported.');
  return `https://www.youtube.com/watch?v=${id}`;
}

export function validateJob(body = {}) {
  const url = normalizeUrl(body.url);
  const format = body.format;
  if (!['mp3', 'mp4'].includes(format)) throw new AppError('Choose MP3 audio or MP4 video.');
  const quality = body.quality ?? (format === 'mp3' ? 192 : null);
  if (format === 'mp3' ? ![128, 192, 320].includes(quality)
    : quality !== null && (!Number.isInteger(quality) || quality < 1 || quality > 8640)) {
    throw new AppError('Choose one of the available quality settings.');
  }
  return { url, format, quality };
}

export function safeFilename(title, extension) {
  const name = String(title || 'YouTube download').normalize('NFKC')
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '').slice(0, 120);
  return `${name || 'YouTube download'}.${extension}`;
}
