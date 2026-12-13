# WaveDrop — YouTube to MP3 / MP4

A Node.js + Express app with a browser UI for your trusted LAN. Paste a YouTube video URL, choose a format and quality, convert, and download. Runs as one Docker Compose service on a Proxmox VM or LXC.

## Start with Docker Compose

Copy this project folder to your Linux server. Install Docker Engine and the Docker Compose plugin using the [official Docker instructions](https://docs.docker.com/engine/install/). From the project directory:

```sh
cp .env.example .env
docker compose up -d --build --wait
```

Open **http://SERVER-IP:3000**. Replace `SERVER-IP` with your VM or LXC's LAN IP, not the Proxmox host's IP. On the machine running Docker, use **http://localhost:3000**.

The image includes Node 22, Python, FFmpeg/FFprobe, and `yt-dlp[default]`, including its matching EJS scripts. No host media tools or API keys are needed. The container runs as a non-root user and restarts automatically. There is no login; deploy it on your trusted LAN.

## Proxmox setup

**VM:** A Debian or Ubuntu VM with Docker Engine and Compose is the straightforward option. Start with 2 CPU cores, 2 GB RAM, and enough disk space for source downloads plus converted files. MP4 re-encoding benefits from additional CPU and memory. Give the VM a stable LAN IP or DHCP reservation.

**LXC:** Use a Debian or Ubuntu container and enable **Nesting** in Proxmox → container → Options → Features before installing Docker. Additional configuration can depend on the Proxmox version and container settings. If Docker cannot start in your LXC, use a VM. Do not make a container privileged just to run this app.

Allow inbound TCP port `3000` from your LAN in the guest and Proxmox firewall if enabled. The guest needs outbound Internet access and working DNS to reach YouTube and its media servers. No public hosting or port forwarding is required.

## Using the app

1. Paste a standard YouTube, Shorts, or `youtu.be` video link.
2. The app automatically loads the title, channel, thumbnail, duration, and available video resolutions after you paste a link. Click **Preview** to retry or refresh the lookup.
3. Select **MP3** at 128, 192 (default), or 320 kbps; or **MP4** at one of that video's available resolutions. For example, a video available at 240p and 480p offers exactly those choices. The highest available resolution is selected initially. Changing the URL clears the old choices while the new video loads.
4. Click **Convert**. The app shows queue position, video lookup, downloading, and processing. Download percentages appear when the source reports a usable total; processing has an indeterminate indicator.
5. Click **Download** when ready. Your browser decides whether to save immediately or show a location picker.

MP4 uses H.264 video and AAC audio. Compatible streams are copied; other codecs are converted with FFmpeg. The selected resolution must be available on the source and is checked again when conversion starts; if availability changed, refresh the preview. Portrait video labels use the shorter dimension (for example, 480×854 is 480p), and conversion preserves its orientation and resolution. MP3 choices are output encoding bitrates; a higher bitrate does not improve the quality of the original audio.

One conversion runs at a time, with up to ten waiting. **Cancel** stops an active conversion and its child processes or removes a queued job. The current job reconnects after a page refresh in the same browser tab. You can convert another video after a job finishes; save the previous file first, since there is no history/library screen.

Only individual public, finished videos are supported. Playlist parameters on a video URL are ignored; playlist-only links, ongoing livestreams, private videos, and authenticated downloads are unsupported. Use with videos you own or have permission to download.

## Configuration

Edit `.env`, then run `docker compose up -d` to apply changes.

| Variable | Default | Purpose |
| --- | --- | --- |
| `BIND_IP` | `0.0.0.0` | Guest interface to expose; set the guest LAN IP to restrict binding. |
| `PORT` | `3000` | Published host port; the container always listens on 3000. |
| `JOB_TIMEOUT_MINUTES` | `60` | Maximum active conversion time, including lookup and processing. |
| `FILE_TTL_MINUTES` | `60` | How long a finished file remains downloadable. |
| `MAX_QUEUE` | `10` | Number of waiting jobs, in addition to the single active job. |
| `YT_DLP_VERSION` | `2026.10.26` | Pinned downloader release installed at image build time. |

Temporary files live in the named `conversion-data` Docker volume, mounted at `/data`. Expired files become unavailable at the expiry time and are removed by a sweep every 30 seconds; an ongoing download can finish before deletion. Failed and cancelled files are removed immediately. Startup removes leftover job directories, so completed and interrupted jobs do not survive an app restart. Run only one app instance against this volume.

Files are not size-capped; provision disk for the videos you convert. Source and output can coexist during processing. No permanent media library, database, or Redis service is required.

## Operations and updates

```sh
docker compose ps
docker compose logs -f --tail 100
curl http://localhost:3000/api/health
docker compose stop
docker compose up -d --wait
```

Health reports the installed tool versions and returns HTTP 503 if a tool is missing. Startup checks dependencies once; restart after changing a native installation.

YouTube changes can require a new yt-dlp release. Set `YT_DLP_VERSION` in `.env` to the desired published release, then rebuild:

```sh
docker compose build --pull
docker compose up -d --wait
```

The version change invalidates the dependency build layer. To refresh OS packages without changing the downloader pin, use `docker compose build --pull --no-cache` instead. Do not update tools inside a running container; rebuilding preserves your chosen version across recreation. The [yt-dlp EJS guide](https://github.com/yt-dlp/yt-dlp/wiki/EJS) explains its Node runtime and companion script requirements.

**Troubleshooting:** “Unavailable” generally means the video was removed or needs access. A bot/authentication message can mean YouTube is restricting requests from your server's IP; try again later and check downloader updates. This app does not import browser cookies or bypass authentication. Network errors require working guest DNS and outbound access. For a server health failure, inspect the container logs. Low disk space requires freeing space on the Docker volume's backing disk. Restarting clears the app's temporary jobs but also invalidates existing download links.

## Local development without Docker

Requires Node >=22, Python, FFmpeg/FFprobe, and yt-dlp with its default dependencies. For example, with FFmpeg installed through your OS package manager:

```sh
python3 -m venv .venv
.venv/bin/pip install 'yt-dlp[default]==2026.10.26'
npm ci
PATH="$PWD/.venv/bin:$PATH" npm run dev
```

Open http://localhost:3000. Native mode uses `.data/jobs` by default and accepts `HOST`, `PORT`, `DATA_DIR`, `YT_DLP_PATH`, `FFMPEG_PATH`, and `FFPROBE_PATH`, plus the timeout/retention/queue variables above. Native `npm start` does not automatically load `.env`; export variables in your shell if needed. `DATA_DIR` must be writable and reserved for this application's temporary jobs.

## Tests

```sh
npm ci
npm test
```

The Node test suite exercises URL and quality validation, API responses, queue saturation and ordering, cancellation, timeout, failure cleanup, expiry, download isolation, restart cleanup, and child-process handling. Tests use temporary directories and mocked conversion workers and do not call YouTube.

Run the optional real-FFmpeg regression test inside the image (it generates its own video and does not call YouTube):

```sh
docker compose run --rm -e RUN_MEDIA_TESTS=1 -v "$PWD/test:/app/test:ro" converter node --test
```

For a live smoke test, convert an accessible video to each format through the UI and inspect the result with FFprobe:

```sh
ffprobe -v error -show_entries stream=codec_name,codec_type,width,height,bit_rate -of json downloaded-file.mp4
ffprobe -v error -show_entries stream=codec_name,codec_type,bit_rate -of json downloaded-file.mp3
```

## API

All JSON endpoints return `{ "error": "Readable message" }` on failure. Requests with an `Origin` header must match the app's host. The frontend and API share one origin; no CORS configuration is needed.

| Method | Endpoint | Behavior |
| --- | --- | --- |
| GET | `/api/health` | Readiness and dependency versions. |
| POST | `/api/preview` | Body: `{ "url": "https://youtu.be/VIDEO_ID" }`; returns title, thumbnail, duration in seconds, channel, and `videoQualities` (unique available resolutions in ascending order). At most two simultaneous lookups; 45-second timeout. |
| POST | `/api/jobs` | Body: `{ "url": "…", "format": "mp3", "quality": 192 }`; returns HTTP 202 with job state. MP3 quality is 128, 192, or 320. MP4 quality must be a numeric resolution returned by preview; availability is rechecked by the worker. Omitted quality means 192 kbps for MP3 or highest available resolution for MP4. |
| GET | `/api/jobs/:id` | Job state, nullable progress, queue position, metadata, error, expiry timestamp in milliseconds, and download URL when completed. |
| DELETE | `/api/jobs/:id` | Cancel a queued/running job and return its state. |
| GET | `/api/jobs/:id/download` | Download an attachment; HTTP 409 while not ready, 410 after expiry, 404 for an unknown job. |

States: `queued`, `fetching`, `downloading`, `processing`, `completed`, `failed`, `cancelled`, `expired`. State is held in memory. Terminal records are eventually removed; restart invalidates all job IDs. Internal disk paths and tool output are never returned by the job API.
