/** Counts failures per key inside a time window, for PIN guessing limits. */
export class FailureLimiter {
  constructor(max, windowMs) {
    this.max = max;
    this.windowMs = windowMs;
    this.entries = new Map();
  }

  blocked(key) {
    const entry = this.entries.get(key);
    if (!entry) return false;
    if (entry.resetAt <= Date.now()) {
      this.entries.delete(key);
      return false;
    }
    return entry.count >= this.max;
  }

  fail(key) {
    const now = Date.now();
    let entry = this.entries.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + this.windowMs };
      this.entries.set(key, entry);
    }
    entry.count++;
  }
}
