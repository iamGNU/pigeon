import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import yazl from 'yazl';
import QRCode from 'qrcode';

import { loadConfig, ROOT } from './config.js';
import { Store, newId } from './store.js';
import { Hub } from './hub.js';
import { FailureLimiter } from './limiter.js';
import { lanUrls } from './netinfo.js';
import { createOrders } from './orders.js';
import { listInstallers, INSTALLER } from './downloads.js';
import {
  HttpError,
  resolveChannel,
  channelKeyFor,
  canAccess,
  audience,
  channelsFor,
} from './channels.js';
import {
  describeFile,
  contentDisposition,
  cleanPath,
  uniquePath,
  zipName,
  formatBytes,
} from './files.js';

const COOKIE = 'ls_device';
const COOKIE_MAX_AGE = 400 * 24 * 3600 * 1000; // browsers cap cookies at about 400 days; renewed on every visit
const EXPIRY = { '1h': 3_600_000, '1d': 86_400_000, '7d': 604_800_000, forever: null };
const MAX_TEXT = 100_000;
const MAX_ROOMS = 200;
const MAX_PENDING_PER_DEVICE = 20;
const SWEEP_MS = 30_000;
const PENDING_IDLE_MS = 60 * 60 * 1000; // an unfinished upload is dropped after an hour of silence
const DEVICE_FORGET_MS = 60 * 24 * 3600 * 1000; // a device unseen for 60 days is forgotten
const SOCKET_IDLE_MS = 120_000;
const HANDOVER_MS = 60_000; // a forwarding link from an old address is good for one use within a minute

const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;

function readCookie(req, name) {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

/** False only for a browser request that comes from a different website. */
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

/** The host name a request was sent to, without the port. */
function hostOf(req) {
  return String(req.headers.host ?? '').replace(/:\d+$/, '').toLowerCase();
}

function cleanName(input, max) {
  return String(input ?? '')
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function cleanText(input) {
  if (input === undefined || input === null) return '';
  const text = String(input).replace(/\r\n?/g, '\n').replace(/\u0000/g, '').trim();
  if (text.length > MAX_TEXT) {
    throw new HttpError(413, `Text can be at most ${MAX_TEXT.toLocaleString('en')} characters.`);
  }
  return text;
}

function expiryFrom(key) {
  if (!Object.hasOwn(EXPIRY, key)) throw new HttpError(400, 'Unknown expiry option.');
  return EXPIRY[key] === null ? null : Date.now() + EXPIRY[key];
}

/**
 * Builds the whole server. Nothing listens until `listen()` is called.
 * `overrides` replace settings from config.json (used by the tests).
 */
export function createApp(overrides = {}) {
  const config = loadConfig(overrides);
  fs.mkdirSync(config.dataDir, { recursive: true });
  const store = new Store(config.dataDir);
  store.load();

  // The admin command-line tool proves it runs on this machine by reading this file.
  const adminToken = crypto.randomBytes(24).toString('hex');
  fs.writeFileSync(path.join(config.dataDir, 'admin-token'), adminToken, { mode: 0o600 });

  let announcedName = null; // "<name>.local" once the network has been told about it
  const pending = new Map(); // upload id -> upload in progress
  const pinDeviceLimit = new FailureLimiter(5, 60_000);
  const pinRoomLimit = new FailureLimiter(20, 10 * 60_000);
  const handovers = new Map(); // one-time token -> { deviceId, expires }
  const oldHosts = new Set(config.previousNames.map((name) => `${name}.local`));

  const deviceFromReq = (req) => store.deviceByToken(readCookie(req, COOKIE));

  const hub = new Hub({
    authenticate: deviceFromReq,
    allowOrigin: sameOrigin,
    onPresence(device, online) {
      if (!store.devices.has(device.id)) return;
      if (online && !device.seen) {
        device.seen = true;
        store.scheduleSave();
      }
      if (!online) store.touch(device);
      hub.send('all', { type: 'device', device: viewDevice(device) });
    },
    hello: (device) => ({ type: 'hello', ...snapshot(device) }),
  });

  const orders = createOrders({
    store,
    hub,
    dataDir: config.dataDir,
    viewDevice,
    // Only the tests set this (from code, never from config.json): they serve pages from this machine.
    allowPrivateLinks: overrides.allowPrivateLinks === true,
  });

  // ------------------------------------------------------------------- views
  // What the browser is told. Stored secrets (token and PIN hashes) never leave.

  function viewDevice(device) {
    return {
      id: device.id,
      name: device.name,
      color: device.color,
      kind: device.kind,
      online: hub.isOnline(device.id),
      lastSeen: device.lastSeen,
    };
  }

  function viewRoom(room, viewerId) {
    return {
      id: room.id,
      name: room.name,
      locked: Boolean(room.pinHash),
      joined: store.canAccessRoom(room, viewerId),
      mine: room.createdBy === viewerId,
      createdAt: room.createdAt,
    };
  }

  function viewItem(item, viewerId) {
    return {
      id: item.id,
      seq: item.seq,
      channel: channelKeyFor(item.channel, viewerId),
      sender: item.sender,
      senderName: item.senderName,
      badge: item.badge ?? null,
      text: item.text,
      files: item.files.map((f) => ({
        id: f.id,
        name: f.name,
        path: f.path,
        size: f.size,
        preview: describeFile(f.name).preview,
      })),
      createdAt: item.createdAt,
      expiresAt: item.expiresAt,
    };
  }

  function channelSummaries(device) {
    const out = {};
    for (const channel of channelsFor(store, device)) {
      const list = store.byChannel.get(channel);
      const last = list[list.length - 1];
      out[channelKeyFor(channel, device.id)] = {
        unread: store.unreadCount(device, channel),
        lastSeq: last.seq,
        lastAt: last.createdAt,
      };
    }
    return out;
  }

  /** Everything one device is allowed to know, as of now. */
  function snapshot(device) {
    return {
      me: { ...viewDevice(device), custom: device.custom },
      devices: [...store.devices.values()]
        .filter((d) => d.seen || d.id === device.id)
        .map(viewDevice),
      rooms: [...store.rooms.values()].map((room) => viewRoom(room, device.id)),
      channels: channelSummaries(device),
      orders: orders.snapshotFor(device),
    };
  }

  // ----------------------------------------------------------------- actions

  // Each receiver is told its own unread count, so badges never drift.
  const unreadFor = (deviceId, channel) => {
    const device = store.devices.get(deviceId);
    return device ? store.unreadCount(device, channel) : 0;
  };

  function announceItem(item) {
    hub.send(audience(store, item.channel), (id) => ({
      type: 'item',
      item: viewItem(item, id),
      unread: unreadFor(id, item.channel),
    }));
  }

  function removeAndAnnounce(item) {
    const targets = audience(store, item.channel);
    store.removeItem(item.id);
    hub.send(targets, (id) => ({
      type: 'item-removed',
      id: item.id,
      channel: channelKeyFor(item.channel, id),
      unread: unreadFor(id, item.channel),
    }));
  }

  function removeRoomAndAnnounce(room) {
    store.removeRoom(room.id);
    hub.send('all', { type: 'room-removed', id: room.id });
  }

  function forgetDevice(device) {
    hub.disconnect(device.id);
    store.removeDevice(device.id);
    hub.send('all', { type: 'device-removed', id: device.id });
  }

  async function cancelUpload(upload) {
    upload.cancelled = true;
    pending.delete(upload.id);
    await fs.promises
      .rm(upload.dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
      .catch(() => {});
  }

  async function ensureSpace(bytes) {
    let free;
    try {
      const stats = await fs.promises.statfs(config.dataDir);
      free = stats.bavail * stats.bsize;
    } catch {
      return; // cannot measure on this system; the write itself will fail if the disk is full
    }
    let reserved = 0;
    for (const upload of pending.values()) {
      for (const slot of upload.files) if (slot.state !== 'done') reserved += slot.size;
    }
    if (free - reserved - bytes < config.minFreeDisk) {
      throw new HttpError(
        507,
        'The server is almost out of disk space. Ask whoever runs Pigeon to free some up.',
      );
    }
  }

  let lastDevicePrune = 0;

  /** Housekeeping: expired items, abandoned uploads and long-gone devices. */
  function sweep(now = Date.now()) {
    for (const item of [...store.items.values()]) {
      if (item.expiresAt !== null && item.expiresAt <= now) removeAndAnnounce(item);
    }
    for (const upload of [...pending.values()]) {
      if (now - upload.lastActivity > PENDING_IDLE_MS) cancelUpload(upload);
    }
    if (now - lastDevicePrune >= 3_600_000) {
      lastDevicePrune = now;
      const kept = orders.keptDevices();
      for (const device of [...store.devices.values()]) {
        if (hub.isOnline(device.id) || kept.has(device.id)) continue;
        const idle = now - device.lastSeen;
        // A registration that never opened the page is junk after a day.
        if (idle > DEVICE_FORGET_MS || (!device.seen && idle > 86_400_000)) forgetDevice(device);
      }
    }
  }

  // ------------------------------------------------------------------ express

  const app = express();
  app.disable('x-powered-by');
  const json = express.json({ limit: '2mb' });

  const auth = (req, _res, next) => {
    const device = deviceFromReq(req);
    if (!device) return next(new HttpError(401, 'This device is not registered yet.'));
    req.device = device;
    next();
  };

  const adminOnly = (req, _res, next) => {
    const from = req.socket.remoteAddress;
    const local = from === '127.0.0.1' || from === '::1' || from === '::ffff:127.0.0.1';
    const given = Buffer.from(String(req.headers['x-admin-token'] ?? ''));
    const real = Buffer.from(adminToken);
    if (local && given.length === real.length && crypto.timingSafeEqual(given, real)) return next();
    next(new HttpError(404, 'Not found.'));
  };

  // --- earlier names: forward page loads to the current name, as the same person

  const cookieOptions = { httpOnly: true, sameSite: 'lax', maxAge: COOKIE_MAX_AGE, path: '/' };

  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (req.path.startsWith('/api/') || !oldHosts.has(hostOf(req))) return next();
    // Pages still open on the old address keep working (the API is not
    // forwarded); the next time they load, they move.
    const port = String(req.headers.host).match(/:(\d+)$/)?.[1];
    const target = `http://${config.localName}.local${port ? `:${port}` : ''}`;
    res.set('Cache-Control', 'no-store');
    const device = deviceFromReq(req);
    if (!device) return res.redirect(302, `${target}/`);
    const now = Date.now();
    for (const [key, entry] of handovers) if (entry.expires <= now) handovers.delete(key);
    const token = crypto.randomBytes(24).toString('base64url');
    handovers.set(token, { deviceId: device.id, expires: now + HANDOVER_MS });
    // A #room:… part of the old address is kept by the browser across the redirects.
    res.redirect(302, `${target}/handover?t=${token}`);
  });

  app.get('/handover', (req, res) => {
    const token = String(req.query.t ?? '');
    const entry = handovers.get(token);
    handovers.delete(token);
    // A browser that already has an identity on this address keeps it.
    if (entry && entry.expires > Date.now() && !deviceFromReq(req)) {
      const device = store.devices.get(entry.deviceId);
      if (device) res.cookie(COOKIE, store.addToken(device), cookieOptions);
    }
    res.set('Cache-Control', 'no-store').redirect(302, '/');
  });

  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.method !== 'GET' && req.method !== 'HEAD' && !sameOrigin(req)) {
      return next(new HttpError(403, 'Requests from other websites are not allowed.'));
    }
    next();
  });

  // --- identity

  app.post('/api/bootstrap', async (req, res) => {
    let device = deviceFromReq(req);
    let token = readCookie(req, COOKIE);
    if (!device) ({ device, token } = store.createDevice(req.headers['user-agent']));
    res.cookie(COOKIE, token, cookieOptions);
    store.touch(device);
    store.noteClient(device, req.headers['user-agent']);

    const port = server.address()?.port ?? config.port;
    res.json({
      app: {
        name: config.appName,
        version: VERSION,
        maxFileSize: config.maxFileSize,
        maxFilesPerShare: config.maxFilesPerShare,
        currency: config.currency,
        expiryOptions: Object.keys(EXPIRY),
        lanUrls: await lanUrls(port, announcedName),
      },
      ...snapshot(device),
    });
  });

  app.patch('/api/me', auth, json, (req, res) => {
    const name = cleanName(req.body?.name, 32);
    if (!name) throw new HttpError(400, 'Enter a name.');
    // Devices linked together are one person, with one name.
    const linked = [...store.devices.values()].filter((d) => d.personId === req.device.personId);
    for (const device of linked) {
      store.renameDevice(device, name);
      hub.send('all', { type: 'device', device: viewDevice(device) });
    }
    res.json({ me: { ...viewDevice(req.device), custom: true } });
  });

  // --- items

  app.get('/api/items', auth, (req, res) => {
    const { channel } = resolveChannel(store, String(req.query.channel ?? ''), req.device);
    const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 50));
    const before = Number(req.query.before) > 0 ? Number(req.query.before) : Infinity;
    const { items, hasMore } = store.listItems(channel, { before, limit });
    res.json({ items: items.map((item) => viewItem(item, req.device.id)), hasMore });
  });

  app.post('/api/items', auth, json, (req, res) => {
    const { channel, type } = resolveChannel(store, req.body?.channel, req.device);
    const onRequest = type === 'request';
    // Comments on purchase requests are records: they never expire.
    const expiresAt = onRequest ? null : expiryFrom(req.body?.expiresIn);
    const text = cleanText(req.body?.text);
    if (!text) throw new HttpError(400, 'Type something to send.');
    const badge = onRequest ? orders.commentBadge(req.device, channel) : null;
    const item = store.addItem({ channel, sender: req.device, text, expiresAt, badge });
    store.touch(req.device);
    if (onRequest) orders.onComment(item, req.device);
    announceItem(item);
    res.status(201).json({ item: viewItem(item, req.device.id) });
  });

  app.delete('/api/items/:id', auth, (req, res) => {
    const item = store.items.get(req.params.id);
    if (!item || !canAccess(store, item.channel, req.device.id)) {
      throw new HttpError(404, 'This was already removed.');
    }
    if (item.sender !== req.device.id) throw new HttpError(403, 'Only the sender can delete this.');
    if (item.channel.startsWith('req:')) orders.onCommentDeleted(item, req.device);
    removeAndAnnounce(item);
    res.json({ ok: true });
  });

  app.post('/api/read', auth, json, (req, res) => {
    const { channel } = resolveChannel(store, req.body?.channel, req.device);
    store.markRead(req.device, channel, req.body?.seq);
    const unread = store.unreadCount(req.device, channel);
    // Other tabs of the same person clear their badge too.
    hub.send([req.device.id], { type: 'read', channel: req.body.channel, unread });
    res.json({ unread });
  });

  // --- uploads: announce the files, send each one, then commit

  app.post('/api/uploads', auth, json, async (req, res) => {
    const { type } = resolveChannel(store, req.body?.channel, req.device);
    if (type !== 'request') expiryFrom(req.body?.expiresIn); // checked now, applied when the upload is committed
    const text = cleanText(req.body?.text);
    const files = req.body?.files;
    if (!Array.isArray(files) || files.length === 0) {
      throw new HttpError(400, 'Choose at least one file.');
    }
    if (files.length > config.maxFilesPerShare) {
      throw new HttpError(400, `You can share up to ${config.maxFilesPerShare} files at once.`);
    }
    const mine = [...pending.values()].filter((u) => u.owner === req.device.id).length;
    if (mine >= MAX_PENDING_PER_DEVICE) {
      throw new HttpError(429, 'Too many uploads are in progress. Wait for some to finish.');
    }

    const used = new Set();
    const slots = [];
    let total = 0;
    for (const file of files) {
      const size = Number(file?.size);
      if (!Number.isSafeInteger(size) || size < 0) throw new HttpError(400, 'Invalid file size.');
      const relPath = uniquePath(cleanPath(file?.path || file?.name), used);
      const name = relPath.slice(relPath.lastIndexOf('/') + 1);
      if (size > config.maxFileSize) {
        throw new HttpError(
          413,
          `"${name}" is larger than the ${formatBytes(config.maxFileSize)} limit.`,
        );
      }
      total += size;
      slots.push({ id: newId(16), name, path: relPath, size, state: 'waiting' });
    }
    await ensureSpace(total);

    const id = newId(12);
    const dir = path.join(store.tmpDir, id);
    await fs.promises.mkdir(dir, { recursive: true });
    pending.set(id, {
      id,
      owner: req.device.id,
      channelKey: req.body.channel,
      expiresIn: req.body.expiresIn,
      text,
      files: slots,
      dir,
      cancelled: false,
      lastActivity: Date.now(),
    });
    res.status(201).json({ uploadId: id });
  });

  function findUpload(req) {
    const upload = pending.get(req.params.uploadId);
    if (!upload || upload.owner !== req.device.id) {
      throw new HttpError(404, 'This upload has expired. Please send the files again.');
    }
    return upload;
  }

  // The file arrives as the raw request body and is written straight to disk.
  app.put('/api/uploads/:uploadId/files/:index', auth, (req, res) => {
    const upload = findUpload(req);
    const slot = upload.files[Number(req.params.index)];
    if (!slot) throw new HttpError(404, 'Unknown file.');
    if (slot.state !== 'waiting') throw new HttpError(409, 'This file was already uploaded.');

    const refuse = (status, message) => {
      // The browser may still be sending; answer, then drop the connection.
      res.set('Connection', 'close').status(status).json({ error: message });
      res.on('finish', () => req.destroy());
    };
    const announced = req.headers['content-length'];
    if (announced !== undefined && Number(announced) !== slot.size) {
      return refuse(400, 'The file changed while it was being sent. Please try again.');
    }

    slot.state = 'receiving';
    const tmpPath = path.join(upload.dir, slot.id);
    const out = fs.createWriteStream(tmpPath);
    let received = 0;
    let settled = false;

    const settle = async (err) => {
      if (settled) return;
      settled = true;
      if (!err) {
        slot.state = 'done';
        upload.lastActivity = Date.now();
        return res.json({ ok: true });
      }
      slot.state = 'waiting';
      out.destroy();
      await fs.promises.rm(tmpPath, { force: true, maxRetries: 3, retryDelay: 200 }).catch(() => {});
      if (res.headersSent || res.destroyed || req.socket.destroyed) return; // sender went away
      if (err instanceof HttpError) return refuse(err.status, err.message);
      if (err.code === 'ENOSPC') return refuse(507, 'The server ran out of disk space.');
      console.error('Upload failed:', err);
      refuse(500, 'The upload failed on the server.');
    };

    req.on('data', (chunk) => {
      if (settled) return;
      if (upload.cancelled) return settle(new HttpError(410, 'This upload was cancelled.'));
      received += chunk.length;
      upload.lastActivity = Date.now();
      if (received > slot.size) {
        req.pause();
        return settle(new HttpError(413, 'The file is larger than announced.'));
      }
      if (!out.write(chunk)) {
        req.pause();
        out.once('drain', () => req.resume());
      }
    });
    req.on('end', () => out.end());
    req.on('error', settle);
    req.on('close', () => {
      if (!req.complete) settle(new Error('The sender disconnected.'));
    });
    out.on('error', settle);
    out.on('finish', () => {
      settle(
        received === slot.size
          ? null
          : new HttpError(400, 'The upload was incomplete. Please try again.'),
      );
    });
  });

  app.post('/api/uploads/:uploadId/commit', auth, async (req, res) => {
    const upload = findUpload(req);
    if (upload.files.some((slot) => slot.state !== 'done')) {
      throw new HttpError(409, 'Some files have not finished uploading.');
    }
    pending.delete(upload.id);
    try {
      // The room may have been deleted while the files were on their way.
      const { channel, type } = resolveChannel(store, upload.channelKey, req.device);
      const onRequest = type === 'request';
      const files = [];
      for (const slot of upload.files) {
        await fs.promises.rename(path.join(upload.dir, slot.id), path.join(store.filesDir, slot.id));
        files.push({ id: slot.id, name: slot.name, path: slot.path, size: slot.size });
      }
      const item = store.addItem({
        channel,
        sender: req.device,
        text: upload.text,
        files,
        expiresAt: onRequest ? null : expiryFrom(upload.expiresIn),
        badge: onRequest ? orders.commentBadge(req.device, channel) : null,
      });
      store.touch(req.device);
      if (onRequest) orders.onComment(item, req.device);
      announceItem(item);
      res.status(201).json({ item: viewItem(item, req.device.id) });
    } finally {
      await cancelUpload(upload); // removes the now-empty temp folder (or the files, on failure)
    }
  });

  app.delete('/api/uploads/:uploadId', auth, async (req, res) => {
    const upload = pending.get(req.params.uploadId);
    if (upload && upload.owner === req.device.id) await cancelUpload(upload);
    res.json({ ok: true });
  });

  // --- downloads

  function findFile(req) {
    const item = store.fileIndex.get(req.params.fileId);
    if (!item || !canAccess(store, item.channel, req.device.id)) {
      throw new HttpError(404, 'This file is no longer available.');
    }
    return item.files.find((f) => f.id === req.params.fileId);
  }

  app.get(['/api/files/:fileId', '/api/files/:fileId/:name'], auth, (req, res, next) => {
    const file = findFile(req);
    const { preview, mime } = describeFile(file.name);
    const inline = req.query.dl !== '1' && preview !== null;
    res.set({
      'Content-Type': inline ? mime : 'application/octet-stream',
      'Content-Disposition': contentDisposition(inline ? 'inline' : 'attachment', file.name),
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, max-age=3600',
    });
    // Uploaded content must never run scripts as part of Pigeon. Browsers'
    // built-in PDF viewers refuse to load under "sandbox", and PDFs cannot
    // script the page, so they are the one exception.
    if (preview !== 'pdf') {
      res.set('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'");
    }
    res.sendFile(file.id, { root: store.filesDir, dotfiles: 'allow', cacheControl: false }, (err) => {
      if (!err) return;
      if (res.headersSent) return res.destroy(); // the download was interrupted part-way
      for (const header of ['Content-Disposition', 'Content-Security-Policy']) res.removeHeader(header);
      res.set('Cache-Control', 'no-store');
      if (err.status === 416) return next(new HttpError(416, 'That part of the file does not exist.'));
      next(new HttpError(404, 'This file is no longer available.'));
    });
  });

  app.get('/api/items/:id/zip', auth, (req, res) => {
    const item = store.items.get(req.params.id);
    if (!item || !canAccess(store, item.channel, req.device.id) || item.files.length === 0) {
      throw new HttpError(404, 'These files are no longer available.');
    }
    const zip = new yazl.ZipFile();
    zip.on('error', () => res.destroy());
    // If the download is cancelled, yazl may still try to write a little more.
    zip.outputStream.on('error', () => {});
    const used = new Set();
    for (const file of item.files) {
      // Stored without compression: quick, and the total size is known up front.
      zip.addFile(path.join(store.filesDir, file.id), uniquePath(file.path, used), {
        compress: false,
        mtime: new Date(item.createdAt),
      });
    }
    res.set({
      'Content-Type': 'application/zip',
      'Content-Disposition': contentDisposition('attachment', zipName(item)),
      'X-Content-Type-Options': 'nosniff',
    });
    res.on('close', () => zip.outputStream.destroy());
    zip.end((totalSize) => {
      if (totalSize > 0) res.set('Content-Length', String(totalSize));
      zip.outputStream.pipe(res);
    });
  });

  // --- rooms

  app.post('/api/rooms', auth, json, (req, res) => {
    const name = cleanName(req.body?.name, 40);
    if (!name) throw new HttpError(400, 'Give the room a name.');
    const pin = req.body?.pin === undefined || req.body?.pin === null ? '' : String(req.body.pin);
    if (pin && (pin.length < 4 || pin.length > 32)) {
      throw new HttpError(400, 'A PIN must be 4 to 32 characters long.');
    }
    if (store.rooms.size >= MAX_ROOMS) throw new HttpError(400, 'There are too many rooms already.');
    for (const room of store.rooms.values()) {
      if (room.name.toLowerCase() === name.toLowerCase()) {
        throw new HttpError(409, 'A room with that name already exists.');
      }
    }
    const room = store.createRoom({ name, pin, createdBy: req.device.id });
    hub.send('all', (id) => ({ type: 'room', room: viewRoom(room, id) }));
    res.status(201).json({ room: viewRoom(room, req.device.id) });
  });

  app.post('/api/rooms/:id/join', auth, json, (req, res) => {
    const room = store.rooms.get(req.params.id);
    if (!room) throw new HttpError(404, 'That room no longer exists.');
    if (!store.canAccessRoom(room, req.device.id)) {
      const deviceKey = `${req.device.id}:${room.id}`;
      if (pinDeviceLimit.blocked(deviceKey) || pinRoomLimit.blocked(room.id)) {
        throw new HttpError(429, 'Too many wrong PINs. Wait a minute and try again.');
      }
      if (!store.checkPin(room, String(req.body?.pin ?? ''))) {
        pinDeviceLimit.fail(deviceKey);
        pinRoomLimit.fail(room.id);
        throw new HttpError(403, 'That PIN is not right.');
      }
      store.joinRoom(room, req.device.id);
      // What was shared before joining should not show up as a pile of unread items.
      store.markRead(req.device, `room:${room.id}`, store.seq);
    }
    const view = viewRoom(room, req.device.id);
    hub.send([req.device.id], { type: 'room', room: view });
    res.json({ room: view });
  });

  app.delete('/api/rooms/:id', auth, (req, res) => {
    const room = store.rooms.get(req.params.id);
    if (!room) throw new HttpError(404, 'That room no longer exists.');
    if (room.createdBy !== req.device.id) {
      throw new HttpError(403, 'Only the person who created a room can delete it.');
    }
    removeRoomAndAnnounce(room);
    res.json({ ok: true });
  });

  // --- the desktop app: how it recognises a Pigeon server, and its installers

  app.get('/api/health', (_req, res) => {
    res.set('Cache-Control', 'no-store').json({ app: 'pigeon', name: config.appName, version: VERSION });
  });

  const downloadsDir = path.join(config.dataDir, 'downloads');

  app.get('/api/desktop', auth, (_req, res) => {
    res.json({
      files: listInstallers(downloadsDir).map(({ name, size, platform, arch }) => ({ name, size, platform, arch })),
      releases: config.desktopRepo ? `https://github.com/${config.desktopRepo}/releases/latest` : null,
    });
  });

  app.get('/downloads/:name', (req, res) => {
    const name = req.params.name;
    const file = path.join(downloadsDir, name);
    if (!INSTALLER.test(name) || !fs.existsSync(file)) throw new HttpError(404, 'That download is not available.');
    res.set({
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': contentDisposition('attachment', name),
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-cache',
    });
    res.sendFile(file);
  });

  // --- QR code

  app.get('/api/qr.svg', auth, async (req, res) => {
    const text = String(req.query.u ?? '');
    if (!/^https?:\/\/[^\s]{1,300}$/.test(text)) throw new HttpError(400, 'Invalid address.');
    const svg = await QRCode.toString(text, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
    res.type('image/svg+xml').set('Cache-Control', 'private, max-age=300').send(svg);
  });

  // --- admin (this machine only; used by `npm run admin`)

  const nameOf = (id) => store.devices.get(id)?.name ?? 'someone who left';
  function describeChannel(channel) {
    if (channel === 'office') return 'Office board';
    if (channel.startsWith('room:')) {
      return `Room: ${store.rooms.get(channel.slice(5))?.name ?? '(deleted)'}`;
    }
    if (channel.startsWith('req:')) {
      return `Request #${orders.book.requests.get(channel.slice(4))?.number ?? '?'}`;
    }
    const [, a, b] = channel.split(':');
    return `Private: ${nameOf(a)} and ${nameOf(b)}`;
  }

  app.get('/api/admin/usage', adminOnly, async (_req, res) => {
    let free = null;
    try {
      const stats = await fs.promises.statfs(config.dataDir);
      free = stats.bavail * stats.bsize;
    } catch {
      /* not available on this system */
    }
    res.json({
      dataDir: config.dataDir,
      items: store.items.size,
      files: store.fileIndex.size,
      bytes: store.totalBytes(),
      free,
      rooms: store.rooms.size,
      devices: store.devices.size,
      online: [...store.devices.keys()].filter((id) => hub.isOnline(id)).length,
    });
  });

  app.get('/api/admin/items', adminOnly, (_req, res) => {
    res.json({
      items: [...store.items.values()].map((item) => ({
        id: item.id,
        where: describeChannel(item.channel),
        sender: store.devices.get(item.sender)?.name ?? item.senderName,
        files: item.files.length,
        bytes: item.files.reduce((sum, f) => sum + f.size, 0),
        label: item.files[0]?.path ?? item.text.slice(0, 60),
        createdAt: item.createdAt,
        expiresAt: item.expiresAt,
      })),
    });
  });

  app.delete('/api/admin/items/:id', adminOnly, (req, res) => {
    const item = store.items.get(req.params.id);
    if (!item) throw new HttpError(404, 'No item has that id.');
    removeAndAnnounce(item);
    res.json({ ok: true });
  });

  app.post('/api/admin/purge', adminOnly, json, (req, res) => {
    const days = Number(req.body?.olderThanDays);
    if (!(days >= 0)) throw new HttpError(400, 'Give a number of days.');
    const cutoff = Date.now() - days * 86_400_000;
    // Comments and files on purchase requests are records and are never purged.
    const old = [...store.items.values()].filter(
      (item) => item.createdAt <= cutoff && !item.channel.startsWith('req:'),
    );
    let bytes = 0;
    for (const item of old) {
      bytes += item.files.reduce((sum, f) => sum + f.size, 0);
      removeAndAnnounce(item);
    }
    res.json({ removed: old.length, bytes });
  });

  app.get('/api/admin/rooms', adminOnly, (_req, res) => {
    res.json({
      rooms: [...store.rooms.values()].map((room) => {
        const items = store.byChannel.get(`room:${room.id}`) ?? [];
        return {
          id: room.id,
          name: room.name,
          locked: Boolean(room.pinHash),
          createdBy: nameOf(room.createdBy),
          members: room.members.length,
          items: items.length,
          bytes: items.reduce((sum, item) => sum + item.files.reduce((s, f) => s + f.size, 0), 0),
        };
      }),
    });
  });

  app.delete('/api/admin/rooms/:id', adminOnly, (req, res) => {
    const room = store.rooms.get(req.params.id);
    if (!room) throw new HttpError(404, 'No room has that id.');
    removeRoomAndAnnounce(room);
    res.json({ ok: true });
  });

  app.get('/api/admin/people', adminOnly, (_req, res) => {
    res.json({
      people: [...store.devices.values()].map((device) => ({
        id: device.id,
        name: device.name,
        kind: device.kind,
        app: device.app ?? null, // 'desktop' or 'browser'; null until it opens Pigeon again after an update
        appVersion: device.appVersion ?? null,
        online: hub.isOnline(device.id),
        createdAt: device.createdAt,
        lastSeen: device.lastSeen,
      })),
    });
  });

  app.delete('/api/admin/people/:id', adminOnly, (req, res) => {
    const device = store.devices.get(req.params.id);
    if (!device) throw new HttpError(404, 'No person has that id.');
    forgetDevice(device);
    res.json({ ok: true });
  });

  orders.mount(app, { auth, json, adminOnly });

  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Not found.')));

  // --- the page itself

  const PAGE_CSP = [
    "default-src 'self'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "style-src 'self' 'unsafe-inline'",
    "connect-src 'self' ws: wss:",
    "frame-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'self'",
  ].join('; ');

  // For "Add to Home screen" on phones: the name and icon under it. It opens in
  // the browser ("browser"), because a separate full-screen app gets its own
  // cookies on iPhones and would count as a new device.
  app.get('/manifest.webmanifest', (_req, res) => {
    res.set({ 'Content-Type': 'application/manifest+json; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.send(
      JSON.stringify({
        name: config.appName,
        short_name: config.appName.slice(0, 12),
        description: 'Files and purchase requests for the office',
        start_url: '/',
        scope: '/',
        display: 'browser',
        background_color: '#f4f5f7',
        theme_color: '#0f766e',
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      }),
    );
  });

  app.use(
    express.static(path.join(ROOT, 'public'), {
      setHeaders(res) {
        res.set({
          'Cache-Control': 'no-cache',
          'Content-Security-Policy': PAGE_CSP,
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
        });
      },
    }),
  );

  app.use((_req, _res, next) => next(new HttpError(404, 'Not found.')));

  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, next) => {
    if (res.headersSent) return res.destroy();
    let status = err.status ?? err.statusCode ?? 500;
    let message = err.message;
    if (err.type === 'entity.too.large') message = 'That is too much to send in one go.';
    else if (err.type?.startsWith('entity.') || err.type === 'encoding.unsupported') {
      status = 400;
      message = 'The request could not be understood.';
    }
    // Messages written for people (HttpError) are passed on; anything else
    // unexpected is logged here and kept out of the browser.
    if (status >= 500 && !(err instanceof HttpError)) {
      console.error(err);
      message = 'Something went wrong on the server.';
    }
    res.status(status).json({ error: message });
  });

  // ------------------------------------------------------------------- server

  const server = http.createServer(app);
  // Node's default gives a request five minutes in total, which a 2 GB upload
  // over wifi can exceed. Instead, drop connections that go silent.
  server.requestTimeout = 0;
  server.setTimeout(SOCKET_IDLE_MS);
  server.on('upgrade', (req, socket, head) => hub.handleUpgrade(req, socket, head));

  const sweepTimer = setInterval(() => {
    try {
      sweep();
    } catch (err) {
      console.error('Clean-up failed:', err);
    }
    orders.sweep().catch((err) => console.error('Order backup failed:', err.message));
  }, SWEEP_MS);
  sweepTimer.unref?.();

  return {
    app,
    server,
    store,
    hub,
    config,
    orders,
    sweep,
    /** Call once the local name is being announced, so the page offers it. */
    setAnnouncedName(name) {
      announcedName = name;
    },
    /** Starts listening and resolves to the port in use. */
    listen() {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(config.port, config.host, () => {
          server.off('error', reject);
          resolve(server.address().port);
        });
      });
    },
    async close() {
      clearInterval(sweepTimer);
      hub.close();
      await new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
      await store.flush();
      await orders.flush();
    },
  };
}
