const $ = id => document.getElementById(id);
const form = $('convert-form');
let jobId = null, timer, busy = false, polling = false, previewController, lastStatus, serverReady = false, healthError = false;
let previewVideo = null, previewUrl = null, previewLoading = false, previewTimer;
const terminal = ['completed', 'failed', 'cancelled', 'expired'];
const qualityOptions = {
  mp3: [[128, '128 kbps'], [192, '192 kbps · Recommended'], [320, '320 kbps']],
  mp4: []
};
const qualities = { mp3: 192, mp4: null };
let selectedFormat = 'mp3';

async function api(url, options = {}) {
  const response = await fetch(url, {
    ...options, signal: options.signal || AbortSignal.timeout(60000), headers: { 'Content-Type': 'application/json', ...options.headers }
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) { const error = new Error(result.error || 'The server could not complete this request.'); error.status = response.status; throw error; }
  return result;
}
function showError(message) { $('error').textContent = message || ''; $('error').hidden = !message; }
function updateControls() {
  const needsVideo = selectedFormat === 'mp4' && (!previewVideo || previewUrl !== $('url').value.trim() || !qualityOptions.mp4.length);
  $('quality').disabled = busy || needsVideo;
  $('preview-button').disabled = busy || previewLoading;
  $('convert-button').disabled = busy || !serverReady || needsVideo;
}
function setBusy(value) {
  busy = value;
  for (const input of form.elements) input.disabled = value;
  updateControls();
}
function renderQualities() {
  const options = qualityOptions[selectedFormat];
  if (selectedFormat === 'mp4' && !options.length) {
    $('quality').replaceChildren(new Option(previewLoading ? 'Loading qualities…' : previewVideo ? 'No video formats available' : $('url').value.trim() ? 'Preview needed' : 'Paste a video link first', ''));
  } else {
    const selected = options.some(([value]) => value === qualities[selectedFormat]) ? qualities[selectedFormat] : options.at(-1)[0];
    qualities[selectedFormat] = selected;
    $('quality').replaceChildren(...options.map(([value, label]) => new Option(label, value, false, value === selected)));
  }
  $('quality-hint').textContent = selectedFormat === 'mp3' ? 'MP3 output bitrate. Quality depends on the source.' : previewLoading ? 'Checking this video’s available resolutions.' : 'Only resolutions available for this video.';
  $('convert-label').textContent = `Convert to ${selectedFormat.toUpperCase()}`;
  updateControls();
}
function remember(id) {
  try { if (id) sessionStorage.setItem('wavedrop-job', id); else sessionStorage.removeItem('wavedrop-job'); } catch { /* Storage can be disabled. */ }
}
function duration(seconds) {
  if (seconds == null) return '';
  const h = Math.floor(seconds / 3600), m = Math.floor(seconds % 3600 / 60), s = Math.floor(seconds % 60);
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}
function renderPreview(video) {
  $('preview-empty').hidden = true; $('preview-result').hidden = false;
  $('thumbnail').hidden = !video.thumbnail;
  if (video.thumbnail) $('thumbnail').src = video.thumbnail; else $('thumbnail').removeAttribute('src');
  $('duration').textContent = duration(video.duration); $('duration').hidden = video.duration == null;
  $('video-title').textContent = video.title;
  $('video-channel').textContent = video.channel;
}
function applyVideo(video, url) {
  previewVideo = video; previewUrl = url;
  const resolutions = [...new Set((video.videoQualities || []).filter(value => Number.isInteger(value) && value > 0 && value <= 8640))].sort((a, b) => a - b);
  qualityOptions.mp4 = resolutions.map(value => [value, `${value}p${value === resolutions.at(-1) ? ' · Best available' : ''}`]);
}
async function loadPreview() {
  if (!$('url').reportValidity()) return;
  clearTimeout(previewTimer);
  previewController?.abort(); previewController = new AbortController();
  const controller = previewController;
  const url = $('url').value.trim();
  previewVideo = null; previewUrl = null; qualityOptions.mp4 = [];
  previewLoading = true; renderQualities(); $('preview-status').textContent = 'Looking up your video and available qualities…';
  try {
    const video = await api('/api/preview', { method: 'POST', body: JSON.stringify({ url }), signal: controller.signal });
    if (previewController !== controller || url !== $('url').value.trim()) return;
    applyVideo(video, url);
    renderPreview(video); $('preview-status').textContent = '';
  } catch (error) {
    if (previewController === controller && error.name !== 'AbortError') $('preview-status').textContent = error.message;
  } finally {
    if (previewController === controller) { previewLoading = false; renderQualities(); }
  }
}
$('preview-button').addEventListener('click', loadPreview);
$('url').addEventListener('input', () => {
  clearTimeout(previewTimer); previewController?.abort(); previewController = null;
  previewVideo = null; previewUrl = null; previewLoading = false; qualityOptions.mp4 = []; qualities.mp4 = null;
  $('preview-result').hidden = true; $('preview-empty').hidden = false; $('preview-status').textContent = ''; showError('');
  if (jobId && !busy) { clearTimeout(timer); jobId = null; remember(null); $('job-panel').hidden = true; }
  renderQualities();
  if ($('url').value.trim() && $('url').validity.valid) previewTimer = setTimeout(loadPreview, 600);
});
form.addEventListener('change', event => {
  if (event.target.name !== 'format') return;
  if ($('quality').value) qualities[selectedFormat] = Number($('quality').value);
  selectedFormat = event.target.value;
  renderQualities();
});
$('quality').addEventListener('change', () => { qualities[selectedFormat] = Number($('quality').value); });

function renderJob(job) {
  $('job-panel').hidden = false;
  const titles = { queued: 'You’re in the queue', fetching: 'Getting your video…', downloading: 'Downloading your video…', processing: 'Making the finishing touches…', completed: 'Your download is ready.', failed: 'That didn’t quite work.', cancelled: 'Conversion cancelled.', expired: 'This download has expired.' };
  $('job-title').textContent = titles[job.status] || 'Working…';
  $('job-symbol').textContent = job.status === 'completed' ? '✓' : terminal.includes(job.status) ? '○' : '↻';
  $('job-detail').textContent = job.status === 'queued' ? `Queue position ${job.queuePosition}. Your conversion will start automatically.` : job.error || (job.status === 'processing' ? 'Preparing your file. This can take a few minutes.' : job.status === 'expired' ? 'Convert the video again to get a fresh file.' : job.status === 'cancelled' ? 'No file was saved. You can start another conversion.' : job.title || 'Checking the link and available formats.');
  $('cancel-button').hidden = terminal.includes(job.status);
  $('cancel-button').disabled = false;
  const hasProgress = job.status === 'downloading' && job.progress != null;
  $('progress-track').hidden = terminal.includes(job.status);
  $('progress-fill').classList.toggle('indeterminate', !hasProgress);
  $('progress-fill').style.width = hasProgress ? `${job.progress}%` : '';
  if (hasProgress) {
    $('progress-track').setAttribute('aria-valuenow', job.progress);
    $('job-detail').textContent = `${job.progress}% downloaded${job.title ? ` · ${job.title}` : ''}`;
  } else $('progress-track').removeAttribute('aria-valuenow');
  $('download-area').hidden = job.status !== 'completed';
  $('again-button').hidden = !terminal.includes(job.status);
  if (job.metadata) {
    renderPreview(job.metadata);
    if (!previewVideo && jobId === job.id && $('url').value.trim()) {
      applyVideo(job.metadata, $('url').value.trim()); renderQualities();
    }
  }
  if (job.status === 'completed') {
    $('download-link').href = job.downloadUrl;
    $('download-link').textContent = `Download ${job.format.toUpperCase()} · ${(job.size / 1048576).toFixed(1)} MB ↓`;
    $('expiry-note').textContent = `Available until ${new Date(job.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}. Save a copy to your device.`;
  }
  if (lastStatus !== job.status) { $('job-announcement').textContent = $('job-title').textContent; lastStatus = job.status; }
  setBusy(!terminal.includes(job.status));
  // Keep checking completed files so expiry is reflected without a page refresh.
  if (['failed', 'cancelled', 'expired'].includes(job.status)) { clearTimeout(timer); remember(null); }
  else timer = setTimeout(poll, job.status === 'completed' ? 15000 : 1000);
}
async function poll() {
  clearTimeout(timer);
  if (!jobId || polling) return;
  polling = true;
  const requestedId = jobId;
  try {
    const job = await api(`/api/jobs/${requestedId}`);
    if (jobId !== requestedId) return;
    renderJob(job); showError('');
  }
  catch (error) {
    if (jobId !== requestedId) return;
    showError(error.status === 404 ? 'This conversion is no longer available. The server may have restarted; start a new conversion.' : 'Connection lost. Reconnecting to your server…');
    if (error.status === 404) { remember(null); jobId = null; setBusy(false); $('cancel-button').hidden = true; $('again-button').hidden = false; $('progress-track').hidden = true; $('download-area').hidden = true; $('job-title').textContent = 'Conversion no longer available.'; }
    else timer = setTimeout(poll, 3000);
  } finally { polling = false; }
}
form.addEventListener('submit', async event => {
  event.preventDefault(); if (busy || $('convert-button').disabled) return;
  clearTimeout(timer); clearTimeout(previewTimer); previewController?.abort(); previewController = null; previewLoading = false;
  $('preview-status').textContent = ''; showError(''); setBusy(true);
  try {
    const job = await api('/api/jobs', { method: 'POST', body: JSON.stringify({ url: $('url').value, format: selectedFormat, quality: Number($('quality').value) }) });
    jobId = job.id; remember(jobId); lastStatus = null; renderJob(job);
  } catch (error) { showError(error.message); setBusy(false); }
});
$('cancel-button').addEventListener('click', async () => {
  $('cancel-button').disabled = true;
  try { const job = await api(`/api/jobs/${jobId}`, { method: 'DELETE' }); clearTimeout(timer); renderJob(job); }
  catch (error) { showError(error.message); $('cancel-button').disabled = false; }
});
$('again-button').addEventListener('click', () => {
  clearTimeout(timer); jobId = null; remember(null); $('job-panel').hidden = true; showError(''); setBusy(false); $('url').focus(); $('url').select();
});

async function checkHealth() {
  try {
    await api('/api/health'); serverReady = true;
    if (healthError) { showError(''); healthError = false; }
    $('server-status').replaceChildren();
    const dot = document.createElement('span'); dot.className = 'status-dot';
    $('server-status').append(dot, 'Server ready');
  } catch {
    serverReady = false;
    $('server-status').replaceChildren();
    const dot = document.createElement('span'); dot.className = 'status-dot offline';
    $('server-status').append(dot, 'Server needs attention');
    if (!busy) { showError('The server or its media tools are unavailable. Check /api/health and the server logs.'); healthError = true; }
  }
  updateControls();
}
renderQualities();
checkHealth(); setInterval(checkHealth, 30000);
try { jobId = sessionStorage.getItem('wavedrop-job'); } catch { /* Storage can be disabled. */ }
if (jobId) { setBusy(true); poll(); }
