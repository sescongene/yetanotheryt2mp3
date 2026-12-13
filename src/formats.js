// Use the shorter dimension so portrait videos use the same quality labels as landscape videos.
export function videoQualities(formats = []) {
  const qualities = (Array.isArray(formats) ? formats : []).filter(format =>
    format &&
    format.vcodec && !['none', 'images'].includes(format.vcodec) &&
    !format.has_drm && format.protocol !== 'mhtml' &&
    typeof format.url === 'string' && Number.isInteger(format.height) && format.height > 0 &&
    Number.isInteger(format.width) && format.width > 0
  ).map(format => Math.min(format.width, format.height));
  return [...new Set(qualities.filter(value => value <= 8640))].sort((a, b) => a - b);
}

export function videoSelector(quality) {
  // Select the advertised resolution exactly, including portrait and combined audio/video streams.
  const landscape = `[height=${quality}][width>=${quality}]`;
  const portrait = `[width=${quality}][height>=${quality}]`;
  return `bv${landscape}+ba/b${landscape}/bv${portrait}+ba/b${portrait}`;
}
