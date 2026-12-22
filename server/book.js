import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { newId } from './store.js';

const BACKUPS_KEPT = 30;

export function hashPin(pin, salt) {
  return crypto.scryptSync(String(pin), salt, 32).toString('hex');
}

/**
 * The order tracker's records: approvers and admins ("staff") and purchase
 * requests. Unlike shared files these are business records, so they are kept
 * in their own file (data/orders.json), never expire, and are copied to
 * data/backups/ once a day.
 */
export class OrderBook {
  constructor(dataDir) {
    this.path = path.join(dataDir, 'orders.json');
    this.backupDir = path.join(dataDir, 'backups');
    this.staff = new Map(); // id -> staff member
    this.requests = new Map(); // id -> request
    this.nextNumber = 1;
    this._timer = null;
    this._chain = Promise.resolve();
  }

  load() {
    if (!fs.existsSync(this.path)) return;
    let data;
    try {
      data = JSON.parse(fs.readFileSync(this.path, 'utf8'));
    } catch (err) {
      throw new Error(
        `${this.path} is damaged (${err.message}). Restore the newest copy from ${this.backupDir}.`,
      );
    }
    for (const member of data.staff ?? []) this.staff.set(member.id, member);
    for (const request of data.requests ?? []) this.requests.set(request.id, request);
    this.nextNumber = Math.max(
      Number(data.nextNumber) || 1,
      ...[...this.requests.values()].map((r) => r.number + 1),
    );
  }

  serialize() {
    return JSON.stringify({
      version: 1,
      nextNumber: this.nextNumber,
      staff: [...this.staff.values()],
      requests: [...this.requests.values()],
    });
  }

  scheduleSave() {
    if (this._timer) return;
    this._timer = setTimeout(() => {
      this.flush().catch((err) => console.error('Could not save orders.json:', err.message));
    }, 100);
    this._timer.unref?.();
  }

  /** Writes orders.json now, through a temp file so a crash cannot leave half a file. */
  flush() {
    clearTimeout(this._timer);
    this._timer = null;
    this._chain = this._chain
      .catch(() => {})
      .then(async () => {
        const tmp = `${this.path}.tmp`;
        await fs.promises.writeFile(tmp, this.serialize());
        await fs.promises.rename(tmp, this.path);
      });
    return this._chain;
  }

  /** Keeps one copy of orders.json per day, the last 30 days. Returns the file written, if any. */
  async backup(now = new Date()) {
    if (!fs.existsSync(this.path)) return null;
    await this.flush();
    await fs.promises.mkdir(this.backupDir, { recursive: true });
    const day = now.toISOString().slice(0, 10);
    const target = path.join(this.backupDir, `orders-${day}.json`);
    if (!fs.existsSync(target)) await fs.promises.copyFile(this.path, target);
    const copies = (await fs.promises.readdir(this.backupDir))
      .filter((name) => /^orders-\d{4}-\d{2}-\d{2}\.json$/.test(name))
      .sort();
    for (const old of copies.slice(0, Math.max(0, copies.length - BACKUPS_KEPT))) {
      await fs.promises.rm(path.join(this.backupDir, old), { force: true });
    }
    return target;
  }

  // ---------------------------------------------------------------------- staff

  activeStaff() {
    return [...this.staff.values()].filter((member) => !member.removedAt);
  }

  addStaff({ name, approver, admin, pin }) {
    const salt = crypto.randomBytes(16).toString('hex');
    const member = {
      id: newId(6),
      name,
      approver: Boolean(approver),
      admin: Boolean(admin),
      pinSalt: salt,
      pinHash: hashPin(pin, salt),
      pinVersion: 1, // raised when the PIN changes, which signs out every device
      createdAt: Date.now(),
      removedAt: null,
    };
    this.staff.set(member.id, member);
    this.scheduleSave();
    return member;
  }

  checkPin(member, pin) {
    const given = Buffer.from(hashPin(pin, member.pinSalt), 'hex');
    const real = Buffer.from(member.pinHash, 'hex');
    return given.length === real.length && crypto.timingSafeEqual(given, real);
  }

  setPin(member, pin) {
    member.pinSalt = crypto.randomBytes(16).toString('hex');
    member.pinHash = hashPin(pin, member.pinSalt);
    member.pinVersion += 1;
    this.scheduleSave();
  }

  // ------------------------------------------------------------------- requests

  addRequest(fields) {
    const request = { id: newId(8), number: this.nextNumber++, ...fields };
    this.requests.set(request.id, request);
    this.scheduleSave();
    return request;
  }
}
