import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { randomName, deviceKind, desktopAppVersion, COLOR_COUNT } from './names.js';

export const newId = (bytes = 9) => crypto.randomBytes(bytes).toString('base64url');
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');
const MAX_TOKENS = 5; // one per address the browser has used (name, old name, numeric address)

function hashPin(pin, salt) {
  return crypto.scryptSync(String(pin), salt, 32).toString('hex');
}

/**
 * Everything Pigeon knows, held in memory and written to data/db.json.
 * Uploaded files live in data/files/<file id>; their names are only in db.json.
 *
 * Channels are named "office", "room:<room id>" or "dm:<id>:<id>" (the two
 * device ids in sorted order).
 */
export class Store {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.dbPath = path.join(dataDir, 'db.json');
    this.filesDir = path.join(dataDir, 'files');
    this.tmpDir = path.join(dataDir, 'tmp');

    this.devices = new Map(); // id -> device
    this.tokens = new Map(); // sha256(token) -> device id
    this.rooms = new Map(); // id -> room
    this.items = new Map(); // id -> item
    this.byChannel = new Map(); // channel -> item[], oldest first
    this.fileIndex = new Map(); // file id -> item
    this.seq = 0;

    this._timer = null;
    this._due = 0;
    this._chain = Promise.resolve();
  }

  // ---------------------------------------------------------------- persistence

  load() {
    fs.mkdirSync(this.filesDir, { recursive: true });
    fs.rmSync(this.tmpDir, { recursive: true, force: true });
    fs.mkdirSync(this.tmpDir, { recursive: true });

    if (fs.existsSync(this.dbPath)) {
      let data;
      try {
        data = JSON.parse(fs.readFileSync(this.dbPath, 'utf8'));
      } catch (err) {
        throw new Error(
          `${this.dbPath} is damaged (${err.message}). Move it somewhere else to start fresh.`,
        );
      }
      this.seq = Number(data.seq) || 0;
      for (const device of data.devices ?? []) {
        device.reads ??= {};
        device.personId ??= device.id;
        if (!device.tokenHashes) {
          device.tokenHashes = device.tokenHash ? [device.tokenHash] : [];
          delete device.tokenHash;
        }
        this.devices.set(device.id, device);
        for (const hash of device.tokenHashes) this.tokens.set(hash, device.id);
      }
      for (const room of data.rooms ?? []) this.rooms.set(room.id, room);
      const items = (data.items ?? []).sort((a, b) => a.seq - b.seq);
      for (const item of items) {
        // Drop files that are missing on disk, and items left with nothing in them.
        item.files = item.files.filter((f) => fs.existsSync(path.join(this.filesDir, f.id)));
        if (!item.text && item.files.length === 0) continue;
        this._index(item);
        this.seq = Math.max(this.seq, item.seq);
      }
    }

    // Remove stored files that no item points to (left over from a crash).
    for (const name of fs.readdirSync(this.filesDir)) {
      if (!this.fileIndex.has(name)) fs.rmSync(path.join(this.filesDir, name), { force: true });
    }
  }

  serialize() {
    return JSON.stringify({
      version: 1,
      seq: this.seq,
      devices: [...this.devices.values()],
      rooms: [...this.rooms.values()],
      items: [...this.items.values()],
    });
  }

  /** Ask for db.json to be written soon. Several calls close together cause one write. */
  scheduleSave(delay = 300) {
    const due = Date.now() + delay;
    if (this._timer && this._due <= due) return;
    clearTimeout(this._timer);
    this._due = due;
    this._timer = setTimeout(() => {
      this.flush().catch((err) => console.error('Could not save db.json:', err.message));
    }, delay);
    this._timer.unref?.();
  }

  /** Write db.json now. The write goes to a temp file first so a crash cannot leave half a file. */
  flush() {
    clearTimeout(this._timer);
    this._timer = null;
    this._chain = this._chain
      .catch(() => {})
      .then(async () => {
        const tmp = `${this.dbPath}.tmp`;
        await fs.promises.writeFile(tmp, this.serialize());
        await fs.promises.rename(tmp, this.dbPath);
      });
    return this._chain;
  }

  // -------------------------------------------------------------------- devices

  createDevice(userAgent) {
    const taken = new Set([...this.devices.values()].map((d) => d.name.toLowerCase()));
    const token = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    const id = newId(9);
    const device = {
      id,
      personId: id, // devices linked by QR code share one person id (for purchase requests)
      tokenHashes: [sha256(token)],
      name: randomName(taken),
      custom: false,
      color: crypto.randomInt(COLOR_COUNT),
      kind: deviceKind(userAgent),
      seen: false, // becomes true the first time the page connects for live updates
      createdAt: now,
      lastSeen: now,
      joinSeq: this.seq, // items older than this never count as unread
      reads: {}, // channel -> seq of the newest item this device has read
    };
    this.devices.set(device.id, device);
    this.tokens.set(device.tokenHashes[0], device.id);
    this.scheduleSave();
    return { device, token };
  }

  /**
   * Another key for the same device, for a different address of this server
   * (browsers keep cookies per address). The oldest keys are dropped.
   */
  addToken(device) {
    const token = crypto.randomBytes(32).toString('hex');
    device.tokenHashes.push(sha256(token));
    this.tokens.set(sha256(token), device.id);
    while (device.tokenHashes.length > MAX_TOKENS) this.tokens.delete(device.tokenHashes.shift());
    this.scheduleSave();
    return token;
  }

  deviceByToken(token) {
    if (!token || typeof token !== 'string') return null;
    const id = this.tokens.get(sha256(token));
    return id ? (this.devices.get(id) ?? null) : null;
  }

  touch(device) {
    device.lastSeen = Date.now();
    this.scheduleSave(15_000);
  }

  /**
   * Remembers whether the device last opened Pigeon in the desktop app or in a
   * browser, and the app's version, for the admin's list of people.
   */
  noteClient(device, userAgent) {
    const version = desktopAppVersion(userAgent);
    const app = version ? 'desktop' : 'browser';
    if (device.app === app && device.appVersion === version) return;
    device.app = app;
    device.appVersion = version;
    this.scheduleSave();
  }

  renameDevice(device, name) {
    device.name = name;
    device.custom = true;
    this.scheduleSave();
  }

  /** Forget a device, together with its private conversations. Returns the removed items. */
  removeDevice(id) {
    const device = this.devices.get(id);
    if (!device) return [];
    const removed = [];
    for (const channel of [...this.byChannel.keys()]) {
      if (!channel.startsWith('dm:')) continue;
      const [, a, b] = channel.split(':');
      if (a !== id && b !== id) continue;
      for (const item of [...this.byChannel.get(channel)]) {
        this.removeItem(item.id);
        removed.push(item);
      }
    }
    for (const room of this.rooms.values()) {
      room.members = room.members.filter((m) => m !== id);
    }
    for (const other of this.devices.values()) {
      for (const channel of Object.keys(other.reads)) {
        if (channel.startsWith('dm:') && channel.split(':').includes(id)) delete other.reads[channel];
      }
    }
    for (const hash of device.tokenHashes) this.tokens.delete(hash);
    this.devices.delete(id);
    this.scheduleSave();
    return removed;
  }

  // ---------------------------------------------------------------------- rooms

  createRoom({ name, pin, createdBy }) {
    const room = {
      id: newId(6),
      name,
      pinSalt: null,
      pinHash: null,
      createdBy,
      createdAt: Date.now(),
      members: [createdBy],
    };
    if (pin) {
      room.pinSalt = crypto.randomBytes(16).toString('hex');
      room.pinHash = hashPin(pin, room.pinSalt);
    }
    this.rooms.set(room.id, room);
    this.scheduleSave();
    return room;
  }

  checkPin(room, pin) {
    if (!room.pinHash) return true;
    const given = Buffer.from(hashPin(pin, room.pinSalt), 'hex');
    const real = Buffer.from(room.pinHash, 'hex');
    return given.length === real.length && crypto.timingSafeEqual(given, real);
  }

  canAccessRoom(room, deviceId) {
    return !room.pinHash || room.members.includes(deviceId);
  }

  joinRoom(room, deviceId) {
    if (!room.members.includes(deviceId)) {
      room.members.push(deviceId);
      this.scheduleSave();
    }
  }

  /** Delete a room and everything shared in it. Returns the removed items. */
  removeRoom(id) {
    const channel = `room:${id}`;
    const removed = [...(this.byChannel.get(channel) ?? [])];
    for (const item of removed) this.removeItem(item.id);
    for (const device of this.devices.values()) delete device.reads[channel];
    this.rooms.delete(id);
    this.scheduleSave();
    return removed;
  }

  // ---------------------------------------------------------------------- items

  _index(item) {
    this.items.set(item.id, item);
    let list = this.byChannel.get(item.channel);
    if (!list) this.byChannel.set(item.channel, (list = []));
    list.push(item);
    for (const file of item.files) this.fileIndex.set(file.id, item);
  }

  addItem({ channel, sender, text = '', files = [], expiresAt = null, badge = null }) {
    const item = {
      id: newId(12),
      seq: ++this.seq,
      channel,
      sender: sender.id,
      senderName: sender.name, // shown if the sender's device is later forgotten
      ...(badge ? { badge } : {}), // the sender's role, on purchase request threads
      text,
      files, // [{ id, name, path, size }]
      createdAt: Date.now(),
      expiresAt,
    };
    this._index(item);
    this.scheduleSave();
    return item;
  }

  removeItem(id) {
    const item = this.items.get(id);
    if (!item) return null;
    this.items.delete(id);
    const list = this.byChannel.get(item.channel);
    if (list) {
      const at = list.indexOf(item);
      if (at >= 0) list.splice(at, 1);
      if (list.length === 0) this.byChannel.delete(item.channel);
    }
    for (const file of item.files) {
      this.fileIndex.delete(file.id);
      fs.promises
        .rm(path.join(this.filesDir, file.id), { force: true, maxRetries: 3, retryDelay: 200 })
        .catch((err) => console.error('Could not delete a stored file:', err.message));
    }
    this.scheduleSave();
    return item;
  }

  /** The newest `limit` items in a channel with seq below `before`, oldest first. */
  listItems(channel, { before = Infinity, limit = 50 } = {}) {
    const list = this.byChannel.get(channel) ?? [];
    let end = list.length;
    while (end > 0 && list[end - 1].seq >= before) end--;
    const start = Math.max(0, end - limit);
    return { items: list.slice(start, end), hasMore: start > 0 };
  }

  readSeq(device, channel) {
    return Math.max(device.reads[channel] ?? 0, device.joinSeq ?? 0);
  }

  unreadCount(device, channel) {
    const list = this.byChannel.get(channel);
    if (!list) return 0;
    const readSeq = this.readSeq(device, channel);
    let count = 0;
    for (let i = list.length - 1; i >= 0 && list[i].seq > readSeq; i--) {
      if (list[i].sender !== device.id) count++;
    }
    return count;
  }

  markRead(device, channel, seq) {
    const upTo = Math.min(Number(seq) || 0, this.seq);
    if (upTo > (device.reads[channel] ?? 0)) {
      device.reads[channel] = upTo;
      this.scheduleSave(5_000);
    }
  }

  /** Total bytes of all stored files. */
  totalBytes() {
    let bytes = 0;
    for (const item of this.items.values()) for (const f of item.files) bytes += f.size;
    return bytes;
  }
}
