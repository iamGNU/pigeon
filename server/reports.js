// Spending totals and spreadsheet (CSV) exports for the order tracker.
import { statusLabel } from './requests.js';

const DAY_MS = 24 * 3600 * 1000;
const MAX_GROUPS = 8; // past this, the smallest are folded into "Other"

/** Start of a local day "YYYY-MM-DD", or null. */
function dayStart(text) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(text ?? ''))) return null;
  const [y, m, d] = text.split('-').map(Number);
  const at = new Date(y, m - 1, d).getTime();
  return Number.isFinite(at) ? at : null;
}

/** Reads ?from=YYYY-MM-DD&to=YYYY-MM-DD; both ends included, either may be left out. */
export function parseRange(query) {
  const from = dayStart(query.from);
  const toStart = dayStart(query.to);
  return { from: from ?? -Infinity, to: toStart === null ? Infinity : toStart + DAY_MS - 1 };
}

const monthKey = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

/** Money that was actually spent: bought, and not cancelled afterwards. */
export const isSpend = (request) => Boolean(request.purchase) && request.status !== 'cancelled';

function grouped(list, keyOf, nameOf) {
  const groups = new Map();
  for (const request of list) {
    const key = keyOf(request);
    const group = groups.get(key) ?? { name: nameOf(request), spent: 0, count: 0 };
    group.spent += request.purchase.price;
    group.count++;
    groups.set(key, group);
  }
  const ranked = [...groups.values()].sort((a, b) => b.spent - a.spent || a.name.localeCompare(b.name));
  if (ranked.length <= MAX_GROUPS) return ranked;
  const kept = ranked.slice(0, MAX_GROUPS - 1);
  const rest = ranked.slice(MAX_GROUPS - 1);
  kept.push({
    name: `Other (${rest.length})`,
    other: true,
    spent: rest.reduce((sum, g) => sum + g.spent, 0),
    count: rest.reduce((sum, g) => sum + g.count, 0),
  });
  return kept;
}

const round2 = (n) => Math.round(n * 100) / 100;

/** Spending for purchases made within the range. */
export function spendingReport(requests, range) {
  const list = requests.filter((r) => isSpend(r) && r.purchase.at >= range.from && r.purchase.at <= range.to);
  const spent = list.reduce((sum, r) => sum + r.purchase.price, 0);

  // Months run without gaps from the first purchase to the last, so quiet months show as zero.
  const byMonthMap = new Map();
  for (const r of list) {
    const key = monthKey(r.purchase.at);
    const entry = byMonthMap.get(key) ?? { month: key, spent: 0, count: 0 };
    entry.spent += r.purchase.price;
    entry.count++;
    byMonthMap.set(key, entry);
  }
  const byMonth = [];
  if (list.length) {
    const times = list.map((r) => r.purchase.at);
    const start = new Date(Math.max(Math.min(...times), range.from));
    const end = new Date(Math.min(Math.max(...times), range.to));
    for (let d = new Date(start.getFullYear(), start.getMonth(), 1); d <= end; d.setMonth(d.getMonth() + 1)) {
      const key = monthKey(d.getTime());
      byMonth.push(byMonthMap.get(key) ?? { month: key, spent: 0, count: 0 });
    }
  }

  // Estimates against what was paid, for purchases that had an estimate.
  const estimated = list.filter((r) => r.estPrice !== null && r.estPrice !== undefined);
  const lower = (text) => text.trim().toLowerCase();
  return {
    count: list.length,
    spent: round2(spent),
    average: list.length ? round2(spent / list.length) : 0,
    estimates: {
      count: estimated.length,
      estimated: round2(estimated.reduce((sum, r) => sum + r.estPrice, 0)),
      paid: round2(estimated.reduce((sum, r) => sum + r.purchase.price, 0)),
    },
    byKind: {
      online: round2(list.filter((r) => r.kind === 'online').reduce((s, r) => s + r.purchase.price, 0)),
      market: round2(list.filter((r) => r.kind === 'market').reduce((s, r) => s + r.purchase.price, 0)),
    },
    byMonth: byMonth.map((m) => ({ ...m, spent: round2(m.spent) })),
    byDepartment: grouped(list, (r) => lower(r.department), (r) => r.department).map((g) => ({ ...g, spent: round2(g.spent) })),
    byVendor: grouped(
      list,
      (r) => lower(r.purchase.vendor || r.purchase.shop || '(not recorded)'),
      (r) => r.purchase.vendor || r.purchase.shop || '(not recorded)',
    ).map((g) => ({ ...g, spent: round2(g.spent) })),
  };
}

// ----------------------------------------------------------------- CSV

/**
 * One spreadsheet cell. Text a spreadsheet would run as a formula (it starts
 * with = + - @ or a control character) is prefixed with ' so it stays text.
 */
function cell(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return String(value);
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** CSV with a byte-order mark, so Excel reads names and the currency sign correctly. */
export function toCsv(header, rows) {
  const lines = [header, ...rows].map((row) => row.map(cell).join(','));
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

/** "2026-12-22 14:05" in the server's time zone (the office's). */
export function localTime(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export const REQUEST_COLUMNS = [
  'Number', 'Item', 'Bought', 'Status', 'Department', 'Quantity', 'Unit', 'Urgent', 'Needed by',
  'Requested by', 'Requested at', 'Approver', 'Approved at', 'Estimated price', 'Ordered from or shop',
  'Order number', 'Price paid', 'Ordered at', 'Ordered by', 'Expected', 'Arrived at', 'Kept at',
  'Closed at', 'Link', 'Tracking link',
];

export function requestRow(r) {
  const p = r.purchase ?? {};
  return [
    r.number,
    r.title,
    r.kind === 'online' ? 'Online' : 'Local market',
    statusLabel(r),
    r.department,
    r.quantity,
    r.unit,
    r.urgent ? 'Yes' : 'No',
    r.neededBy ?? '',
    r.requesterName,
    localTime(r.createdAt),
    r.approverName,
    localTime(r.approvedAt),
    r.estPrice ?? '',
    p.vendor || p.shop || '',
    p.orderNo ?? '',
    p.price ?? '',
    localTime(p.at),
    p.by ?? '',
    p.expectedDate ?? '',
    localTime(r.arrival?.at),
    r.arrival?.location ?? '',
    localTime(r.closedAt),
    r.link,
    p.trackingUrl ?? '',
  ];
}

export const LOG_COLUMNS = ['Number', 'When', 'Who', 'As', 'Device', 'What', 'Changes', 'Note', 'Hash'];

export function logRow(entry) {
  return [
    entry.seq,
    localTime(entry.at),
    entry.actor.name,
    entry.actor.as,
    entry.actor.deviceName ?? '',
    entry.text,
    (entry.changes ?? []).map((c) => `${c.field}: ${c.from ?? ''} -> ${c.to ?? ''}`).join('; '),
    entry.note ?? '',
    entry.hash,
  ];
}
