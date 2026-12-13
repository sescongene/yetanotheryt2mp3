import path from 'node:path';
import { realpath, stat, rm } from 'node:fs/promises';
import { run } from './process.js';
import { AppError } from './validation.js';
import { videoQualities, videoSelector } from './formats.js';

const executables = {
  ytdlp: process.env.YT_DLP_PATH || 'yt-dlp',
  ffmpeg: process.env.FFMPEG_PATH || 'ffmpeg',
  ffprobe: process.env.FFPROBE_PATH || 'ffprobe'
};
const baseArgs = ['--ignore-config', '--no-cache-dir', '--no-playlist', '--no-warnings', '--socket-timeout', '20', '--retries', '2', '--js-runtimes', `node:${process.execPath}`];
// Full yt-dlp metadata can include large fragment lists for every format.
const previewTemplate = '{"video":%(.{title,thumbnail,duration,channel,uploader,is_live,is_upcoming,_type})j,'
  + '"formats":%(formats.:.{width,height,vcodec,url,protocol,has_drm}|[])j}';

export async function dependencyHealth() {
  const checks = await Promise.all(Object.entries(executables).map(async ([name, bin]) => {
    try {
      const version = await run(bin, [name === 'ytdlp' ? '--version' : '-version'], { signal: AbortSignal.timeout(4000) });
      return [name, { ready: true, version: version.split('\n')[0] }];
    } catch { return [name, { ready: false }]; }
  }));
  const dependencies = Object.fromEntries(checks);
  return { ready: checks.every(([, value]) => value.ready), dependencies };
}

export async function preview(url, signal) {
  const result = await run(executables.ytdlp, [...baseArgs, '--skip-download', '--print', previewTemplate, '--', url], { signal });
  const { video: info, formats } = JSON.parse(result);
  if (info.is_live || info.is_upcoming) throw new AppError('Live and upcoming videos are not supported. Choose a finished video.');
  if (info._type === 'playlist') throw new AppError('Choose a single video.');
  return {
    title: info.title || 'YouTube video',
    thumbnail: /^https:\/\/(?:i|img)\.ytimg\.com\//.test(info.thumbnail || '') ? info.thumbnail : null,
    duration: Number.isFinite(info.duration) ? info.duration : null,
    channel: info.channel || info.uploader || '',
    videoQualities: videoQualities(formats)
  };
}

export async function convert(job, { signal, update }) {
  update({ status: 'fetching', progress: null });
  const metadata = await preview(job.url, signal);
  const quality = job.format === 'mp4' ? job.quality ?? metadata.videoQualities.at(-1) : job.quality;
  if (job.format === 'mp4' && !metadata.videoQualities.includes(quality)) {
    throw new AppError('That resolution is not available for this video. Refresh the preview and choose an available quality.');
  }
  update({ title: metadata.title, metadata, quality, status: 'downloading', progress: null });
  const selector = job.format === 'mp3' ? 'ba/b' : videoSelector(quality);
  let source;
  await run(executables.ytdlp, [...baseArgs,
    '--newline', '--progress', '--no-simulate',
    '--progress-template', 'download:__PROGRESS__%(progress.{downloaded_bytes,total_bytes,total_bytes_estimate})j',
    '--print', 'after_move:__FILE__%(filepath)j',
    '--merge-output-format', 'mkv', '-f', selector,
    '-S', 'vcodec:h264,acodec:aac',
    '-o', path.join(job.directory, 'source.%(ext)s'), '--', job.url
  ], { signal, captureStdout: false, onLine(line) {
    if (line.startsWith('__FILE__')) {
      try { source = JSON.parse(line.slice(8)); } catch { /* Invalid output is rejected below. */ }
    }
    if (line.startsWith('__PROGRESS__')) {
      try {
        const progress = JSON.parse(line.slice(12));
        const total = progress.total_bytes || progress.total_bytes_estimate;
        const percent = total > 0 ? Math.min(100, Math.max(0, progress.downloaded_bytes / total * 100)) : null;
        update({ progress: Number.isFinite(percent) ? Math.round(percent) : null });
      } catch { /* Ordinary tool output is not application state. */ }
    }
  } });
  const root = await realpath(job.directory);
  if (typeof source !== 'string') throw new Error('Downloader did not produce a file.');
  source = await realpath(source);
  if (path.dirname(source) !== root || !(await stat(source)).isFile()) throw new Error('Invalid download path.');
  update({ status: 'processing', progress: null });
  const output = path.join(job.directory, `output.${job.format}`);
  const args = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-i', source];
  if (job.format === 'mp3') args.push('-map', '0:a:0', '-vn', '-c:a', 'libmp3lame', '-b:a', `${job.quality}k`, '-id3v2_version', '3');
  else {
    const streams = JSON.parse(await run(executables.ffprobe, ['-v', 'error', '-show_streams', '-of', 'json', source], { signal })).streams;
    const video = streams.find(stream => stream.codec_type === 'video');
    const audio = streams.find(stream => stream.codec_type === 'audio');
    if (!video) throw new Error('No video stream found.');
    args.push('-map', '0:v:0', '-map', '0:a:0?');
    if (video.codec_name === 'h264' && video.pix_fmt === 'yuv420p') args.push('-c:v', 'copy');
    else args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2');
    args.push('-c:a', audio?.codec_name === 'aac' ? 'copy' : 'aac', '-movflags', '+faststart');
  }
  args.push('-metadata', `title=${metadata.title}`, output);
  await run(executables.ffmpeg, args, { signal });
  const size = (await stat(output)).size;
  if (!size) throw new Error('The output file is empty.');
  await rm(source, { force: true });
  return { file: output, size, title: metadata.title };
}
