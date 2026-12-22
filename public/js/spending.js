// The Spending tab for admins: a date range, headline numbers, and where the
// money went by month, department and shop. Every chart has a table view, and
// every bar answers hover and keyboard focus with its figures.
import { h, setChildren } from './util.js';
import { icon } from './icons.js';
import { state } from './state.js';
import { api } from './api.js';
import { money } from './orders-data.js';

const PRESETS = [
  ['this-month', 'This month'],
  ['last-month', 'Last month'],
  ['last-3', 'Last 3 months'],
  ['fy', 'This financial year'],
  ['this-year', 'This year'],
  ['all', 'All time'],
];

const view = { preset: 'this-month', from: '', to: '', data: null, loadedKey: null, loading: false, error: null, tables: new Set() };
const root = h('div.spending');
const filters = h('div.filter-bar');
const body = h('div.spending-body');
root.append(filters, body);

const day = (d) => d.toLocaleDateString('en-CA'); // YYYY-MM-DD in local time

function presetRange(key, now = new Date()) {
  const y = now.getFullYear();
  const m = now.getMonth();
  switch (key) {
    case 'this-month':
      return [day(new Date(y, m, 1)), day(now)];
    case 'last-month':
      return [day(new Date(y, m - 1, 1)), day(new Date(y, m, 0))];
    case 'last-3':
      return [day(new Date(y, m - 2, 1)), day(now)];
    case 'fy': // April to March, as in India
      return [day(new Date(m >= 3 ? y : y - 1, 3, 1)), day(now)];
    case 'this-year':
      return [day(new Date(y, 0, 1)), day(now)];
    default:
      return ['', ''];
  }
}

const rangeQuery = () => `from=${encodeURIComponent(view.from)}&to=${encodeURIComponent(view.to)}`;

async function load() {
  const key = rangeQuery();
  if (view.loading === key) return;
  view.loading = key;
  view.error = null;
  draw();
  try {
    const data = await api('GET', `/api/reports/spending?${key}`);
    if (view.loading !== key) return; // the range changed meanwhile
    view.data = data;
    view.loadedKey = key;
  } catch (err) {
    view.error = err.message;
  }
  view.loading = false;
  draw();
}

function choose(preset) {
  view.preset = preset;
  if (preset !== 'custom') [view.from, view.to] = presetRange(preset);
  load();
}

// ------------------------------------------------------------- formatting

const compactNumber = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
const compactMoney = (n) => `${state.app.currency ?? ''}${compactNumber.format(n)}`;
const purchases = (n) => (n === 1 ? '1 purchase' : `${n} purchases`);
const monthName = (key, long = false) => {
  const [y, m] = key.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString(undefined, long ? { month: 'long', year: 'numeric' } : { month: 'short' });
};

// ----------------------------------------------------------------- tooltip

const tip = h('div.chart-tip', { role: 'tooltip', hidden: true });
document.body.append(tip);

function showTip(target, lines) {
  setChildren(tip, h('strong', lines[0]), ...lines.slice(1).map((line) => h('div', line)));
  tip.hidden = false;
  const box = target.getBoundingClientRect();
  const width = tip.offsetWidth;
  const left = Math.min(Math.max(8, box.left + box.width / 2 - width / 2), window.innerWidth - width - 8);
  const top = box.top - tip.offsetHeight - 8;
  tip.style.left = `${left}px`;
  tip.style.top = `${top < 8 ? box.bottom + 8 : top}px`;
}

const hideTip = () => {
  tip.hidden = true;
};

/** Makes a mark answer the pointer and the keyboard with its figures. */
function hoverable(el, lines) {
  el.tabIndex = 0;
  el.setAttribute('aria-label', lines.join(', '));
  el.addEventListener('pointerenter', () => showTip(el, lines));
  el.addEventListener('pointerleave', hideTip);
  el.addEventListener('focus', () => showTip(el, lines));
  el.addEventListener('blur', hideTip);
  return el;
}

// ------------------------------------------------------------------ charts

/** Ranked horizontal bars, largest first, value at the end of each bar. */
function barList(rows) {
  const max = Math.max(...rows.map((r) => r.spent), 1);
  return h(
    'div.bar-list',
    // The whole row answers the pointer: a bar alone is too small a target.
    rows.map((row) =>
      hoverable(
        h(
          'div.bar-row',
          h('div.bar-name', row.name),
          h(
            'div.bar-track',
            h(`div.bar${row.other ? '.other' : ''}`, { style: `width: ${Math.max(0.5, (row.spent / max) * 100)}%` }),
            h('span.bar-value', money(row.spent)),
          ),
        ),
        [money(row.spent), row.name, purchases(row.count)],
      ),
    ),
  );
}

/** Round axis steps: 0, 2K, 4K, ... with the top at or above the largest value. */
function ticksFor(max) {
  if (max <= 0) return [0, 1];
  const rough = max / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((f) => f * power).find((s) => s * 4 >= max) ?? power * 10;
  const ticks = [];
  for (let v = 0; v <= max + step * 0.0001 || ticks.length < 2; v += step) ticks.push(v);
  if (ticks[ticks.length - 1] < max) ticks.push(ticks[ticks.length - 1] + step);
  return ticks;
}

/** Columns over time, one per month, with a hairline grid. The highest month is labelled. */
function monthColumns(months) {
  const ticks = ticksFor(Math.max(...months.map((m) => m.spent)));
  const top = ticks[ticks.length - 1];
  const highest = months.reduce((best, m) => (m.spent > best.spent ? m : best), months[0]);
  const sparse = months.length > 12; // then only some months are named
  return h(
    'div.columns',
    h('div.columns-axis', { 'aria-hidden': 'true' }, ticks.map((t) => h('span', { style: `bottom: ${(t / top) * 100}%` }, compactMoney(t)))),
    h(
      'div.columns-plot',
      h('div.columns-grid', ticks.map((t) => h('span', { style: `bottom: ${(t / top) * 100}%` }))),
      h(
        'div.columns-bars',
        months.map((m, index) => {
          const showYear = index === 0 || m.month.endsWith('-01');
          const named = !sparse || showYear || index === months.length - 1;
          return h(
            'div.column-slot',
            // The full height of the slot answers the pointer, even for a month with nothing spent.
            hoverable(
              h(
                'div.column-area',
                m === highest && m.spent > 0 ? h('span.column-value', { style: `bottom: ${(m.spent / top) * 100}%` }, compactMoney(m.spent)) : null,
                h('div.column', { style: `height: ${(m.spent / top) * 100}%` }),
              ),
              [money(m.spent), monthName(m.month, true), purchases(m.count)],
            ),
            h('span.column-label', named ? monthName(m.month) : '', named && showYear ? h('small', m.month.slice(0, 4)) : null),
          );
        }),
      ),
    ),
  );
}

function table(rows, nameHeader) {
  return h(
    'table.data-table',
    h('thead', h('tr', h('th', nameHeader), h('th.num', 'Spent'), h('th.num', 'Purchases'))),
    h(
      'tbody',
      rows.map((r) => h('tr', h('td', r.name), h('td.num', money(r.spent)), h('td.num', String(r.count)))),
    ),
  );
}

function chartCard(key, title, rows, nameHeader, chart) {
  const asTable = view.tables.has(key);
  return h(
    'section.chart-card',
    h(
      'div.chart-head',
      h('h3', title),
      h(
        'button.btn.ghost.small',
        {
          type: 'button',
          'aria-pressed': String(asTable),
          onclick: () => {
            if (asTable) view.tables.delete(key);
            else view.tables.add(key);
            draw();
          },
        },
        asTable ? 'Show chart' : 'Show table',
      ),
    ),
    asTable ? table(rows, nameHeader) : chart(),
  );
}

// ------------------------------------------------------------------- tiles

function tile(label, value, sub) {
  return h('div.stat', h('div.stat-label', label), h('div.stat-value', value), sub ? h('div.stat-sub', sub) : null);
}

function estimateTile(estimates) {
  if (!estimates.count) return tile('Compared with estimates', '–', 'No purchase here had an estimate');
  const difference = estimates.paid - estimates.estimated;
  const exact = estimates.estimated ? (Math.abs(difference) / estimates.estimated) * 100 : 0;
  const share = exact > 0 && exact < 1 ? 'Less than 1%' : `${Math.round(exact)}%`;
  const value = difference === 0 ? 'Same' : `${money(Math.abs(difference))} ${difference > 0 ? 'over' : 'under'}`;
  return tile(
    'Compared with estimates',
    value,
    `${difference === 0 ? 'As estimated' : `${share} ${difference > 0 ? 'more' : 'less'} than estimated`}, for ${purchases(estimates.count)}`,
  );
}

// -------------------------------------------------------------------- draw

function drawFilters() {
  const dateInput = (which) =>
    h('input.input.date-input', {
      type: 'date',
      value: view[which],
      'aria-label': which === 'from' ? 'From' : 'To',
      onchange: (event) => {
        view[which] = event.target.value;
        view.preset = 'custom';
        load();
      },
    });
  setChildren(
    filters,
    h(
      'div.chips',
      { role: 'group', 'aria-label': 'Period' },
      PRESETS.map(([key, label]) =>
        h('button.chip-btn', { type: 'button', 'aria-pressed': String(view.preset === key), onclick: () => choose(key) }, label),
      ),
    ),
    h('div.date-range', dateInput('from'), h('span.muted', 'to'), dateInput('to')),
  );
}

function drawBody() {
  const data = view.data;
  if (view.error && !data) return setChildren(body, h('p.muted', view.error));
  if (!data) return setChildren(body, h('p.muted', 'Loading…'));
  body.classList.toggle('refreshing', Boolean(view.loading));

  const parts = [];
  if (data.count === 0) {
    parts.push(
      h('div.empty.small', h('span.empty-icon', icon('chart')), h('h2', 'No purchases in this period'), h('p', 'Spending counts requests marked as ordered or bought, except cancelled ones.')),
    );
  } else {
    parts.push(
      h(
        'div.stats',
        tile('Spent', money(data.spent), `Online ${money(data.byKind.online)} · Local market ${money(data.byKind.market)}`),
        tile('Purchases', String(data.count), null),
        tile('Average purchase', money(data.average), null),
        estimateTile(data.estimates),
      ),
    );
    if (data.byMonth.length >= 2) {
      parts.push(
        chartCard('month', 'Spending by month', data.byMonth.map((m) => ({ ...m, name: monthName(m.month, true) })), 'Month', () =>
          monthColumns(data.byMonth),
        ),
      );
    }
    parts.push(
      h(
        'div.chart-pair',
        chartCard('department', 'By department', data.byDepartment, 'Department', () => barList(data.byDepartment)),
        chartCard('vendor', 'By shop or website', data.byVendor, 'Shop or website', () => barList(data.byVendor)),
      ),
    );
  }
  parts.push(
    h(
      'div.downloads',
      icon('download'),
      h('span', 'Spreadsheets:'),
      h('a.link-btn', { href: `/api/reports/purchases.csv?${rangeQuery()}`, download: '' }, 'purchases in this period'),
      h('span.muted', '·'),
      h('a.link-btn', { href: '/api/requests.csv', download: '' }, 'every approved request'),
      h('span.muted', '·'),
      h('a.link-btn', { href: '/api/log.csv', download: '' }, 'the change log'),
    ),
  );
  setChildren(body, parts);
}

function draw() {
  drawFilters();
  drawBody();
}

/** The tab's content. The same element is reused, so the figures stay while new ones load. */
export function renderSpending() {
  if (!view.from && !view.to && view.preset !== 'all') [view.from, view.to] = presetRange(view.preset);
  hideTip();
  draw();
  if (view.loadedKey !== rangeQuery() || !view.data) load();
  return root;
}

/** After a purchase changes, the next visit loads fresh figures. */
export function forgetSpending() {
  view.loadedKey = null;
}
