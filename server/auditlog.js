import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const GENESIS = '0'.repeat(64);

function hashOf(prev, entry) {
  return crypto.createHash('sha256').update(`${prev}\n${JSON.stringify(entry)}`).digest('hex');
}

/**
 * Checks every line of a log file. Each entry carries the hash of the one
 * before it, so editing, removing or reordering a line by hand breaks the
 * chain from that point on. Returns { ok, entries, problem }.
 */
export function verifyLogFile(file) {
  if (!fs.existsSync(file)) return { ok: true, entries: 0, problem: null };
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
  let prev = GENESIS;
  for (const [index, line] of lines.entries()) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      return { ok: false, entries: lines.length, problem: `Line ${index + 1} is not readable.` };
    }
    const { hash, ...rest } = entry;
    if (rest.prev !== prev) {
      return { ok: false, entries: lines.length, problem: `Line ${index + 1} does not follow the line before it.` };
    }
    if (hashOf(prev, rest) !== hash) {
      return { ok: false, entries: lines.length, problem: `Line ${index + 1} was changed after it was written.` };
    }
    prev = hash;
  }
  return { ok: true, entries: lines.length, problem: null };
}

/**
 * The order tracker's record of every change: who did what, when, on which
 * device, and the values before and after. Entries are only ever added, one
 * line each, to data/orders-log.jsonl; nothing in the app can edit or remove
 * them.
 */
export class AuditLog {
  constructor(dataDir) {
    this.path = path.join(dataDir, 'orders-log.jsonl');
    this.entries = [];
    this.byTarget = new Map(); // "request:<id>" -> entries, oldest first
    this.lastHash = GENESIS;
    this.problem = null; // set when the file on disk fails the check
  }

  load() {
    const check = verifyLogFile(this.path);
    if (!check.ok) this.problem = check.problem;
    if (!fs.existsSync(this.path)) return;
    for (const line of fs.readFileSync(this.path, 'utf8').split('\n')) {
      if (!line) continue;
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      this._index(entry);
      this.lastHash = entry.hash ?? this.lastHash;
    }
  }

  _index(entry) {
    this.entries.push(entry);
    for (const target of entry.targets ?? []) {
      let list = this.byTarget.get(target);
      if (!list) this.byTarget.set(target, (list = []));
      list.push(entry);
    }
  }

  /**
   * Records one change. The line is on disk before this returns.
   * @param {object} change
   * @param {object} change.actor    { name, as, staffId?, deviceId?, deviceName? }
   * @param {string} change.action   for example "request.approved"
   * @param {string[]} change.targets  for example ["request:abc", "staff:xyz"]
   * @param {string} change.text     one sentence for people, such as "Approved request #12"
   * @param {object[]} [change.changes]  [{ field, from, to }]
   * @param {string} [change.note]
   */
  add({ actor, action, targets, text, changes = [], note = '' }) {
    const entry = {
      seq: (this.entries[this.entries.length - 1]?.seq ?? 0) + 1,
      at: Date.now(),
      actor,
      action,
      targets,
      text,
      changes,
      note,
      prev: this.lastHash,
    };
    entry.hash = hashOf(this.lastHash, entry);
    fs.appendFileSync(this.path, `${JSON.stringify(entry)}\n`);
    this.lastHash = entry.hash;
    this._index(entry);
    return entry;
  }

  forTarget(target) {
    return this.byTarget.get(target) ?? [];
  }
}
