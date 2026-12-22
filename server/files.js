import path from 'node:path';

const IMAGE = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon', svg: 'image/svg+xml',
};
const VIDEO = {
  mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', ogv: 'video/ogg', mov: 'video/quicktime',
};
const AUDIO = {
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', m4a: 'audio/mp4',
  aac: 'audio/aac', flac: 'audio/flac', opus: 'audio/ogg', weba: 'audio/webm',
};
const TEXT = new Set([
  'txt', 'md', 'markdown', 'log', 'csv', 'tsv', 'json', 'jsonl', 'xml', 'yml', 'yaml', 'ini',
  'conf', 'cfg', 'toml', 'env', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'py', 'rb', 'go', 'rs',
  'java', 'kt', 'c', 'h', 'cc', 'cpp', 'hpp', 'cs', 'php', 'sh', 'bash', 'zsh', 'bat', 'ps1',
  'sql', 'html', 'htm', 'css', 'scss', 'less', 'vue', 'svelte', 'lua', 'pl', 'r', 'swift', 'tex',
  'srt', 'vtt', 'diff', 'patch', 'gradle', 'properties', 'rst',
]);

/**
 * How a stored file is served and previewed, decided only from its name.
 * `mime` is what the browser is told when the file is shown in the page;
 * text-like files (including HTML) are always served as plain text.
 */
export function describeFile(name) {
  const ext = path.extname(String(name)).slice(1).toLowerCase();
  if (IMAGE[ext]) return { preview: 'image', mime: IMAGE[ext] };
  if (VIDEO[ext]) return { preview: 'video', mime: VIDEO[ext] };
  if (AUDIO[ext]) return { preview: 'audio', mime: AUDIO[ext] };
  if (ext === 'pdf') return { preview: 'pdf', mime: 'application/pdf' };
  if (TEXT.has(ext)) return { preview: 'text', mime: 'text/plain; charset=utf-8' };
  return { preview: null, mime: 'application/octet-stream' };
}

/** A Content-Disposition header value that keeps non-English file names intact. */
export function contentDisposition(type, name) {
  const ascii = String(name).replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(String(name)).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/**
 * Turns a file name or relative path from the browser into a safe relative
 * path: forward slashes, no "..", no control characters, and no characters
 * that Windows refuses in file names.
 */
export function cleanPath(input) {
  const parts = String(input ?? '')
    .replace(/\\/g, '/')
    .split('/')
    .map((part) =>
      part
        .replace(/[\u0000-\u001f\u007f]/g, '')
        .replace(/[<>:"|?*]/g, '_')
        .trim()
        .slice(0, 200),
    )
    .filter((part) => part && part !== '.' && part !== '..');
  if (parts.length === 0) return 'file';
  return parts.slice(-20).join('/');
}

/** Returns `relPath`, or a variant like "name (2).txt" if `used` already has it. Adds it to `used`. */
export function uniquePath(relPath, used) {
  let candidate = relPath;
  if (used.has(candidate.toLowerCase())) {
    const dir = path.posix.dirname(relPath);
    const ext = path.posix.extname(relPath);
    const base = path.posix.basename(relPath, ext);
    for (let n = 2; used.has(candidate.toLowerCase()); n++) {
      const name = `${base} (${n})${ext}`;
      candidate = dir === '.' ? name : `${dir}/${name}`;
    }
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

/** Name for the zip of an item: the shared folder's name if there is one. */
export function zipName(item) {
  const tops = new Set(item.files.map((f) => (f.path.includes('/') ? f.path.split('/')[0] : null)));
  if (tops.size === 1 && !tops.has(null)) return `${[...tops][0]}.zip`;
  const day = new Date(item.createdAt).toISOString().slice(0, 10);
  return `Pigeon-${day}.zip`;
}

export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value >= 100 || Number.isInteger(value) ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}
