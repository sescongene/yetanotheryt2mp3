import { spawn } from 'node:child_process';

// Own a process group so cancelling yt-dlp also stops the FFmpeg children it launches.
export function run(command, args, { signal, onLine, captureStdout = true, maxOutput = 8 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const grouped = process.platform !== 'win32';
    const child = spawn(command, args, { shell: false, detached: grouped, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    let output = '', errors = '', pending = '', failure, killTimer;
    function kill(sig) {
      try { if (grouped) process.kill(-child.pid, sig); else child.kill(sig); } catch { /* Already stopped. */ }
    }
    function abort() {
      kill('SIGTERM');
      killTimer ??= setTimeout(() => kill('SIGKILL'), 1500);
      killTimer.unref();
    }
    function outputLimitExceeded() {
      failure = new Error('The conversion tool returned too much output.');
      abort();
    }
    signal?.addEventListener('abort', abort, { once: true });
    child.stdout.on('data', text => {
      if (failure || signal?.aborted) return;
      if (captureStdout) {
        if (output.length + text.length > maxOutput) return outputLimitExceeded();
        output += text;
      }
      if (!onLine) return;
      const lines = (pending + text).split('\n');
      pending = lines.pop();
      for (const line of lines) {
        if (line.length > maxOutput) return outputLimitExceeded();
        onLine(line.endsWith('\r') ? line.slice(0, -1) : line);
      }
      if (pending.length > maxOutput) outputLimitExceeded();
    });
    child.stderr.on('data', chunk => { errors = (errors + chunk.toString()).slice(-16000); });
    child.once('error', error => { failure = error; });
    child.once('close', code => {
      clearTimeout(killTimer);
      signal?.removeEventListener('abort', abort);
      // Descendants may outlive their parent if the parent exits during cancellation.
      if (signal?.aborted) { kill('SIGKILL'); return reject(signal.reason); }
      if (failure) { kill('SIGKILL'); return reject(failure); }
      if (pending) onLine?.(pending);
      if (code !== 0) {
        const error = new Error(errors || `${command} exited with code ${code}.`);
        error.tool = command; return reject(error);
      }
      resolve(output);
    });
  });
}

export function friendlyError(error) {
  const message = error?.message || '';
  if (error?.code === 'ENOENT') return 'A conversion dependency is missing. Check server health and installation.';
  if (/requested format.*not available|no video formats/i.test(message)) return 'This quality is unavailable. Try a lower quality or another video.';
  if (/private|unavailable|removed|not available|members.only|age.restricted/i.test(message)) return 'This video is unavailable or requires access. Try a public, unrestricted video.';
  if (/sign in|confirm.*bot|cookies|403|429|challenge|PO Token/i.test(message)) return 'YouTube blocked this request or requires authentication. Try again later and check for a yt-dlp update.';
  if (/network|timed out|resolve|connection|unable to download/i.test(message)) return 'The server could not reach YouTube. Check its connection and try again.';
  if (/ENOSPC|no space left/i.test(message)) return 'The server has run out of temporary disk space.';
  return 'Conversion failed. Try again or choose a different video or quality.';
}
