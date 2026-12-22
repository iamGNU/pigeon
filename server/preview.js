// Reads a product page to suggest its name and picture. Best effort: many
// shops refuse automated visitors, and then the person types the name.
//
// The server fetches addresses that people paste, so it must never be used to
// reach machines inside the network: every address a name resolves to is
// checked, on every redirect, and private, loopback and link-local ranges are
// refused. Time, size and redirects are limited, and only real pictures
// (JPEG, PNG, GIF, WebP; never SVG) are kept.
import crypto from 'node:crypto';
import dns from 'node:dns';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import zlib from 'node:zlib';

const PAGE_MAX_BYTES = 1_500_000;
const IMAGE_MAX_BYTES = 3_000_000;
const MAX_REDIRECTS = 4;
const TIMEOUT_MS = 10_000;
const CACHE_MS = 30 * 60_000;
const KEEP_FILES_MS = 24 * 3600_000; // pictures looked up but never used in a request
const MAX_AT_ONCE = 4;
const USER_AGENT = 'Mozilla/5.0 (compatible; Pigeon link preview)';

export class PreviewError extends Error {}

// ------------------------------------------------------------ addresses

// Two lists: Node also checks IPv4 addresses against IPv6 rules (as ::ffff:a.b.c.d),
// so one shared list would refuse every IPv4 address.
const blocked4 = new net.BlockList();
const blocked6 = new net.BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], // "this network"
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8],
  ['169.254.0.0', 16], // link-local, including cloud metadata services
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved and broadcast
]) {
  blocked4.addSubnet(address, prefix, 'ipv4');
}
for (const [address, prefix] of [
  ['::', 96], // unspecified, loopback and the old IPv4-compatible form
  ['::ffff:0:0', 96], // IPv4-mapped
  ['64:ff9b::', 96], // NAT64 can lead back to private IPv4
  ['64:ff9b:1::', 48],
  ['100::', 64],
  ['2001::', 32], // Teredo
  ['2001:db8::', 32],
  ['2002::', 16], // 6to4
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link-local
  ['fec0::', 10],
  ['ff00::', 8], // multicast
]) {
  blocked6.addSubnet(address, prefix, 'ipv6');
}

/** Is this an address on the public internet (not inside a home or office network)? */
export function isPublicAddress(address) {
  const family = net.isIP(address);
  if (!family || address.includes('%')) return false;
  try {
    return family === 4 ? !blocked4.check(address, 'ipv4') : !blocked6.check(address, 'ipv6');
  } catch {
    return false;
  }
}

/** A DNS lookup that refuses names pointing at private addresses (all of them are checked). */
export function safeLookup(hostname, options, callback) {
  if (typeof options === 'function') [options, callback] = [{}, options];
  dns.lookup(hostname, { all: true, verbatim: true }, (err, addresses) => {
    if (err) return callback(err);
    if (!addresses.length || addresses.some((a) => !isPublicAddress(a.address))) {
      const refused = new PreviewError('That address is inside a private network.');
      refused.code = 'EPRIVATE';
      return callback(refused);
    }
    if (options?.all) return callback(null, addresses);
    const pick = addresses.find((a) => !options?.family || a.family === options.family) ?? addresses[0];
    return callback(null, pick.address, pick.family);
  });
}

function checkUrl(url, allowPrivate) {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new PreviewError('Only web links can be looked up.');
  if (url.username || url.password) throw new PreviewError('Links with a password cannot be looked up.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  // Numeric addresses skip the DNS lookup, so check them here.
  if (!allowPrivate && net.isIP(host) && !isPublicAddress(host)) {
    throw new PreviewError('That address is inside a private network.');
  }
}

// --------------------------------------------------------------- fetching

function fetchOnce(url, { accept, maxBytes, signal, allowPrivate }) {
  return new Promise((resolve, reject) => {
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.request(
      url,
      {
        method: 'GET',
        agent: false,
        signal,
        lookup: allowPrivate ? undefined : safeLookup,
        headers: {
          'User-Agent': USER_AGENT,
          Accept: accept,
          'Accept-Encoding': 'gzip, deflate, br',
          'Accept-Language': 'en',
        },
      },
      (res) => {
        res.on('error', () => {});
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          try {
            return resolve({ redirect: new URL(res.headers.location, url) });
          } catch {
            return reject(new PreviewError('The link redirects somewhere invalid.'));
          }
        }
        if (status !== 200) {
          res.resume();
          return reject(new PreviewError(`The shop's site answered with error ${status}.`));
        }
        let stream = res;
        const encoding = String(res.headers['content-encoding'] ?? '').trim().toLowerCase();
        if (encoding === 'gzip' || encoding === 'x-gzip') stream = res.pipe(zlib.createGunzip());
        else if (encoding === 'deflate') stream = res.pipe(zlib.createInflate());
        else if (encoding === 'br') stream = res.pipe(zlib.createBrotliDecompress());
        else if (encoding && encoding !== 'identity') {
          res.resume();
          return reject(new PreviewError('The page could not be read.'));
        }
        // Sizes are counted after decompression, so a small "zip bomb" cannot fill memory.
        const chunks = [];
        let size = 0;
        let done = false;
        const finish = (truncated) => {
          if (done) return;
          done = true;
          resolve({ headers: res.headers, body: Buffer.concat(chunks), truncated, url });
          req.destroy();
        };
        stream.on('data', (chunk) => {
          if (done) return;
          size += chunk.length;
          if (size > maxBytes) {
            chunks.push(chunk.subarray(0, chunk.length - (size - maxBytes)));
            return finish(true);
          }
          chunks.push(chunk);
        });
        stream.on('end', () => finish(false));
        stream.on('error', (err) => {
          if (done) return;
          done = true;
          reject(err);
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

async function fetchUrl(start, options) {
  let url = start;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    checkUrl(url, options.allowPrivate); // every redirect is checked again
    const out = await fetchOnce(url, options);
    if (!out.redirect) return out;
    url = out.redirect;
  }
  throw new PreviewError('The link redirects too many times.');
}

// ---------------------------------------------------------------- reading

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', reg: '®', trade: '™', copy: '©' };

export function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code) => {
    if (code[0] === '#') {
      const n = code[1] === 'x' || code[1] === 'X' ? Number.parseInt(code.slice(2), 16) : Number.parseInt(code.slice(1), 10);
      return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : whole;
    }
    return NAMED[code.toLowerCase()] ?? whole;
  });
}

function attr(tag, name) {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
  return m ? decodeEntities(m[1] ?? m[2] ?? m[3]) : null;
}

function findProduct(data, depth = 0) {
  if (!data || typeof data !== 'object' || depth > 4) return null;
  if (Array.isArray(data)) {
    for (const entry of data) {
      const found = findProduct(entry, depth + 1);
      if (found) return found;
    }
    return null;
  }
  const type = [].concat(data['@type'] ?? []);
  if (type.includes('Product') && typeof data.name === 'string') return data;
  return findProduct(data['@graph'], depth + 1);
}

/** Drops the shop's own name from a page title ("Drill bits | Example Tools" -> "Drill bits"). */
function withoutSiteName(title, host) {
  const site = host.replace(/^www\./, '').split('.')[0].toLowerCase();
  if (site.length < 3) return title;
  // Parts alternate with the separators between them: [part, separator, part, ...].
  const parts = title.split(/(\s[|–—-]\s|\s?:\s)/);
  const mentions = (i) => parts[i].toLowerCase().includes(site);
  // "Drill bits : Amazon.in: Tools" -> everything from the shop's name on goes.
  for (let i = 2; i < parts.length; i += 2) {
    if (mentions(i)) {
      parts.length = i - 1;
      break;
    }
  }
  // "Amazon.in: Drill bits" -> the leading shop name goes.
  if (parts.length > 2 && mentions(0)) parts.splice(0, 2);
  return parts.join('');
}

const tidy = (text) => decodeEntities(String(text ?? '')).replace(/\s+/g, ' ').trim();

/** The product name and picture address in a page, as far as they can be found. */
export function extractPreview(html, pageUrl) {
  const head = html.slice(0, 800_000);
  const metas = new Map();
  for (const [tag] of head.matchAll(/<meta\b[^>]*>/gi)) {
    const key = (attr(tag, 'property') ?? attr(tag, 'name') ?? attr(tag, 'itemprop'))?.toLowerCase();
    const content = attr(tag, 'content');
    if (key && content && !metas.has(key)) metas.set(key, content);
  }
  let product = null;
  for (const [, json] of head.matchAll(/<script\b[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      product = findProduct(JSON.parse(json));
    } catch {
      /* broken JSON-LD is common */
    }
    if (product) break;
  }
  const titleTag = head.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1];
  const raw = tidy(metas.get('og:title') ?? product?.name ?? metas.get('twitter:title') ?? titleTag ?? '');
  const title = raw ? withoutSiteName(raw, pageUrl.hostname).slice(0, 200) : null;

  const productImage = [].concat(product?.image ?? [])[0];
  const imageText =
    metas.get('og:image:secure_url') ??
    metas.get('og:image') ??
    metas.get('twitter:image') ??
    metas.get('twitter:image:src') ??
    (typeof productImage === 'string' ? productImage : productImage?.url) ??
    null;
  let imageUrl = null;
  try {
    const resolved = imageText ? new URL(imageText.trim(), pageUrl) : null;
    if (resolved && (resolved.protocol === 'http:' || resolved.protocol === 'https:')) imageUrl = resolved;
  } catch {
    /* not a usable address */
  }
  return { title: title || null, imageUrl };
}

/** The picture's real format, from its first bytes (never from what the server claims). */
export function sniffImage(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpg';
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  const start = buffer.subarray(0, 6).toString('latin1');
  if (start === 'GIF87a' || start === 'GIF89a') return 'gif';
  if (buffer.subarray(0, 4).toString('latin1') === 'RIFF' && buffer.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  return null;
}

export const IMAGE_TYPES = { jpg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp' };
const TOKEN = /^[a-f0-9]{32}\.(jpg|png|gif|webp)$/;

function charsetOf(headers) {
  const label = String(headers['content-type'] ?? '').match(/charset=["']?([\w-]+)/i)?.[1] ?? 'utf-8';
  try {
    return new TextDecoder(label);
  } catch {
    return new TextDecoder('utf-8');
  }
}

// -------------------------------------------------------------- previewer

/**
 * @param {{ dir: string, allowPrivate?: boolean }} options
 *   allowPrivate is for the tests, which serve pages from this machine.
 */
export function createLinkPreviewer({ dir, allowPrivate = false }) {
  fs.mkdirSync(dir, { recursive: true });
  const cache = new Map(); // url -> { at, result }
  let active = 0;

  async function saveImage(imageUrl, signal) {
    try {
      const out = await fetchUrl(imageUrl, {
        accept: 'image/webp,image/png,image/jpeg,image/gif;q=0.9',
        maxBytes: IMAGE_MAX_BYTES,
        signal,
        allowPrivate,
      });
      const ext = out.truncated ? null : sniffImage(out.body);
      if (!ext) return null;
      const token = `${crypto.randomBytes(16).toString('hex')}.${ext}`;
      await fs.promises.writeFile(path.join(dir, token), out.body);
      return token;
    } catch {
      return null; // a page without a usable picture is fine
    }
  }

  /** Resolves to { title, image (a token for imagePath), problem }; never rejects for a bad page. */
  async function preview(text) {
    let url;
    try {
      url = new URL(String(text ?? '').trim());
      checkUrl(url, allowPrivate);
    } catch (err) {
      return { title: null, image: null, problem: err instanceof PreviewError ? err.message : 'That is not a web link.' };
    }
    const key = url.href;
    const cached = cache.get(key);
    if (cached && Date.now() - cached.at < CACHE_MS && (!cached.result.image || imagePath(cached.result.image))) {
      return cached.result;
    }
    if (active >= MAX_AT_ONCE) return { title: null, image: null, problem: 'Busy looking up other links. Try again in a moment.' };
    active++;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const page = await fetchUrl(url, {
        accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
        maxBytes: PAGE_MAX_BYTES,
        signal: controller.signal,
        allowPrivate,
      });
      const type = String(page.headers['content-type'] ?? '');
      if (type && !/html|xml/i.test(type)) {
        return { title: null, image: null, problem: 'That link is not a web page.' };
      }
      const { title, imageUrl } = extractPreview(charsetOf(page.headers).decode(page.body), page.url);
      const image = imageUrl ? await saveImage(imageUrl, controller.signal) : null;
      const result = { title, image, problem: title ? null : 'The page does not say what the product is called.' };
      cache.set(key, { at: Date.now(), result });
      if (cache.size > 300) cache.delete(cache.keys().next().value);
      return result;
    } catch (err) {
      const problem =
        err instanceof PreviewError
          ? err.message
          : controller.signal.aborted
            ? 'The shop took too long to answer.'
            : err.code === 'ENOTFOUND'
              ? 'That site could not be found.'
              : 'The page could not be read.';
      return { title: null, image: null, problem };
    } finally {
      clearTimeout(timer);
      active--;
    }
  }

  /** The file for a picture token, or null. */
  function imagePath(token) {
    if (!TOKEN.test(String(token ?? ''))) return null;
    const file = path.join(dir, token);
    return fs.existsSync(file) ? file : null;
  }

  /** Removes pictures that were looked up but never used. */
  async function sweep(now = Date.now()) {
    const names = await fs.promises.readdir(dir).catch(() => []);
    for (const name of names) {
      const file = path.join(dir, name);
      const stat = await fs.promises.stat(file).catch(() => null);
      if (stat && now - stat.mtimeMs > KEEP_FILES_MS) await fs.promises.rm(file, { force: true });
    }
    for (const [key, entry] of cache) if (now - entry.at > CACHE_MS) cache.delete(key);
  }

  return { preview, imagePath, sweep };
}
