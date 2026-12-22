// The Orders screens: the lists of requests for each role, the form for a new
// request, and (for admins) spending, the change log and the team.
import { $, h, setChildren, timeAgo, formatFull, linkify, isCoarse, formatBytes, isWide, isNarrow } from './util.js';
import { icon } from './icons.js';
import { state, emit, unreadOf } from './state.js';
import { api } from './api.js';
import { toast, toastError } from './toast.js';
import { startShare } from './uploads.js';
import {
  needsMe, upsertRequest, money, tone, progressOf, ORDER_LISTS, orderPages, defaultList, currentList, listCount,
} from './orders-data.js';
import { describeValue, deviceNote } from './request-card.js';
import { addStaffDialog, editStaffDialog, resetPinDialog, removeStaff } from './staff.js';
import { renderSpending, forgetSpending } from './spending.js';
import { openMenu } from './menu.js';
import { backButton } from './feed.js';
import { whoAmI } from './sidebar.js';

const pane = $('orders');
const listPane = $('list-pane');
let route = 'orders/mine';
let filterText = '';
let departments = null; // suggestions for the form, loaded once
const finished = { loading: false, loaded: false, hasMore: false };
const logView = { entries: [], hasMore: false, query: '', loaded: false, problem: null };

const LISTS = new Set(['mine', 'approve', 'buy']);
const TOOLS = new Set(['spending', 'log', 'team']);
const LIST_HINTS = {
  mine: 'What you asked for, and how far each one has got',
  approve: 'Requests sent to you for a decision',
  buy: 'Approved requests to buy and keep up to date',
};

export const isOrdersRoute = (key) => key === 'orders' || key?.startsWith('orders/');

/** Shows the Orders screen for a route such as "orders/approve" or "orders/new". */
export function showOrders(key) {
  const [, asked, id] = key.split('/');
  const tab = asked || currentList();
  const known = orderPages().find((page) => page.key === tab);
  if (known && !known.show()) return emit('navigate', `orders/${defaultList()}`);
  if (LISTS.has(tab)) state.ordersList = tab;
  const next = `orders/${tab}${id ? `/${id}` : ''}`;
  // Coming back to a form that is still on screen (a reconnect, an update): keep what was typed.
  if ((tab === 'new' || tab === 'edit') && next === route && pane.querySelector('form.req-form')) {
    syncListPane(next);
    return renderHeader();
  }
  route = next;
  if (tab === 'log' && !logView.loaded) loadLog();
  renderOrders();
}

/** Leaves the form: it is thrown away, so the next one starts empty. */
function closeForm(to) {
  pane.replaceChildren();
  route = 'orders';
  emit('navigate', to);
}

/** Redraws the screen, unless a form is open (typing must never be lost). */
export function refreshOrders() {
  if (!isOrdersRoute(state.current)) {
    if (!listPane.hidden) renderListPane();
    return;
  }
  if (route.startsWith('orders/new') || route.startsWith('orders/edit')) {
    syncListPane(route);
    return renderHeader();
  }
  renderOrders();
}

// --------------------------------------------------------- the list beside

/**
 * On wide screens the list of requests stays on the left while a request,
 * the form or nothing yet is open on the right.
 */
export function syncListPane(key) {
  const tab = isOrdersRoute(key) ? key.split('/')[1] ?? '' : '';
  const want = isWide() && (key.startsWith('req:') || (isOrdersRoute(key) && !TOOLS.has(tab)));
  listPane.hidden = !want;
  document.body.classList.toggle('split', want);
  if (want) renderListPane();
  return want;
}

function renderListPane() {
  const tab = currentList();
  const scroll = listPane.querySelector('.list-body')?.scrollTop ?? 0;
  setChildren(
    listPane,
    h('div.list-head', h('h1.head-title', ORDER_LISTS.find((list) => list.key === tab).title)),
    h('div.list-body', listBody(tab, { beside: true })),
  );
  listPane.querySelector('.list-body').scrollTop = scroll;
}

// ------------------------------------------------------------------ header

/** Spending, the log and the team, on a phone. Computers have them in the sidebar and under your name. */
function adminMenu(anchor) {
  openMenu(
    anchor,
    [
      { label: 'Spending', icon: 'chart', onSelect: () => emit('navigate', 'orders/spending') },
      { label: 'Log', icon: 'list', onSelect: () => emit('navigate', 'orders/log') },
      { label: 'Approvers and admins', icon: 'users', onSelect: () => emit('navigate', 'orders/team') },
      '-',
      {
        label: 'Download the log as a spreadsheet',
        icon: 'download',
        onSelect: () => h('a', { href: '/api/log.csv', download: '' }).click(),
      },
    ],
    { label: 'Orders', align: 'end' },
  );
}

/** On a phone, where there is no sidebar: New, and the admin's pages. */
function headButtons() {
  return [
    h('button.btn.primary.small', { type: 'button', onclick: () => emit('navigate', 'orders/new') }, icon('plus'), h('span', 'New')),
    state.staff?.admin
      ? h(
          'button.icon-btn',
          { type: 'button', title: 'More', 'aria-label': 'Spending, log and team', 'aria-haspopup': 'menu', onclick: (event) => adminMenu(event.currentTarget) },
          icon('more'),
        )
      : null,
  ];
}

function renderHeader() {
  const head = $('main-head');
  const [, tab] = route.split('/');
  const split = !listPane.hidden;
  const phone = isNarrow();
  head.hidden = false;
  if (tab === 'new' || tab === 'edit') {
    const title = tab === 'edit' ? 'Change request' : 'New request';
    return setChildren(
      head,
      split ? null : backButton('Orders', () => closeForm('orders')),
      h('div.head-text', h('h1.head-title', title)),
    );
  }
  if (TOOLS.has(tab)) {
    return setChildren(
      head,
      phone ? backButton('Orders', () => emit('navigate', 'orders')) : null,
      h('div.head-text', h('h1.head-title', orderPages().find((page) => page.key === tab).title)),
    );
  }
  if (split) {
    head.hidden = true; // the list beside has its own header
    return;
  }
  if (phone) {
    // One screen for every list: the chips under the header switch between them.
    return setChildren(
      head,
      h('div.head-text', h('h1.head-title', 'Orders'), h('div.head-sub', state.staff ? `${state.staff.name} · ${whoAmI()}` : 'Ask for parts and supplies, and follow them')),
      headButtons(),
    );
  }
  const list = ORDER_LISTS.find((l) => l.key === tab) ?? ORDER_LISTS[0];
  setChildren(head, h('div.head-text', h('h1.head-title', list.title), h('div.head-sub', LIST_HINTS[list.key])));
}

/** Mine, To approve, To order, on a phone: shown when there is more than one. */
function chips(current) {
  const shown = ORDER_LISTS.filter((list) => list.show());
  if (shown.length < 2) return null;
  return h(
    'nav.chips',
    { 'aria-label': 'Which requests' },
    shown.map((tab) => {
      const count = listCount(tab.key);
      return h(
        `button.chip-btn${tab.key === current ? '.active' : ''}`,
        { type: 'button', 'aria-pressed': String(tab.key === current), onclick: () => emit('navigate', `orders/${tab.key}`) },
        tab.label,
        count ? h('span.chip-count', String(count)) : null,
      );
    }),
  );
}

// ------------------------------------------------------------------- lists

function matches(request) {
  if (!filterText) return true;
  const hay = `#${request.number} ${request.title} ${request.department} ${request.requester.name} ${request.purchase?.vendor ?? ''} ${request.purchase?.shop ?? ''}`.toLowerCase();
  return hay.includes(filterText.toLowerCase());
}

/** How far a request has got, as a short line of steps: a small copy of the one on its card. */
function miniSteps(request) {
  const { names, reached, finished, stopped, trouble } = progressOf(request);
  const label = `${request.statusLabel}: step ${reached + 1} of ${names.length}`;
  return h(
    `span.mini-steps${stopped ? '.stopped' : ''}${trouble ? '.trouble' : ''}`,
    { role: 'img', 'aria-label': label, title: label },
    names.map((_, index) => h(`i${index < reached || finished ? '.done' : index === reached ? '.now' : ''}`)),
  );
}

function requestRow(request, { showRequester = true } = {}) {
  const unread = unreadOf(`req:${request.id}`);
  const selected = state.current === `req:${request.id}`;
  const sub = [
    request.department,
    showRequester ? request.requester.name : null,
    request.purchase?.price !== undefined && request.purchase ? money(request.purchase.price) : null,
  ].filter(Boolean);
  return h(
    `button.req-row${needsMe(request) ? '.needs' : ''}${selected ? '.selected' : ''}`,
    { type: 'button', 'aria-current': selected ? 'page' : null, onclick: () => emit('navigate', `req:${request.id}`) },
    h(
      'span.req-main',
      h(
        'span.req-title',
        h('span.req-num', `#${request.number}`),
        h('span.req-name', request.title),
        request.urgent ? h('span.urgent-chip', 'Urgent') : null,
      ),
      miniSteps(request),
      h(
        'span.req-sub',
        h(`span.tone-dot.dot-${tone(request.status)}`),
        h('span.req-state', request.statusLabel),
        sub.length ? h('span', ` · ${sub.join(' · ')}`) : null,
      ),
    ),
    h(
      'span.req-side',
      h('span.req-when', { title: `Updated ${formatFull(request.updatedAt)}` }, timeAgo(request.updatedAt)),
      unread ? h('span.badge', { 'aria-label': `${unread} new comments` }, String(unread)) : null,
    ),
  );
}

function group(title, requests, options, emptyText = null) {
  const shown = requests.filter(matches).sort((a, b) => Number(b.urgent) - Number(a.urgent) || b.updatedAt - a.updatedAt);
  if (!shown.length && !emptyText) return null;
  return h(
    'section.req-group',
    h('h3', title, shown.length ? h('span.count', String(shown.length)) : null),
    shown.length ? h('div.req-list', shown.map((r) => requestRow(r, options))) : h('p.muted.group-empty', emptyText),
  );
}

/** Draws whichever list is on screen: beside, or in the main area. */
function redrawLists() {
  if (!listPane.hidden) renderListPane();
  if (isOrdersRoute(state.current)) renderOrders();
}

async function loadFinished(more = false) {
  if (finished.loading) return;
  finished.loading = true;
  redrawLists();
  try {
    const closed = [...state.requests.values()].filter((r) => r.closed);
    const before = more ? Math.min(...closed.map((r) => r.updatedAt)) : '';
    const data = await api('GET', `/api/requests?scope=closed&limit=50&before=${before}`);
    for (const request of data.requests) state.requests.set(request.id, request);
    finished.hasMore = data.hasMore;
    finished.loaded = true;
  } catch (err) {
    toastError(err);
  } finally {
    finished.loading = false;
    redrawLists();
  }
}

function finishedGroup(filter, options) {
  const done = [...state.requests.values()].filter((r) => r.closed && filter(r));
  if (!finished.loaded) {
    return h(
      'div.finished-more',
      h('button.btn.small.ghost', { type: 'button', disabled: finished.loading, onclick: () => loadFinished() }, finished.loading ? 'Loading…' : 'Show finished requests'),
    );
  }
  return [
    group('Finished', done, options, 'Nothing finished yet.'),
    finished.hasMore
      ? h('div.finished-more', h('button.btn.small.ghost', { type: 'button', disabled: finished.loading, onclick: () => loadFinished(true) }, 'Show older'))
      : null,
  ];
}

function filterBox() {
  const input = h('input.input.list-filter', {
    type: 'search',
    value: filterText,
    placeholder: 'Find a request',
    'aria-label': 'Find a request by name, number, department or person',
    oninput: () => {
      filterText = input.value;
      redrawLists();
      const again = document.querySelector('.list-filter');
      again?.focus();
      again?.setSelectionRange(again.value.length, again.value.length);
    },
  });
  return h('div.filter-row', icon('search'), input);
}

/** The steps every request goes through, shown to someone who has none yet. */
function sampleSteps() {
  return h(
    'ol.steps.sample',
    { 'aria-label': 'The steps of a request' },
    ['Requested', 'Approved', 'Ordered', 'Shipped', 'Arrived', 'Received'].map((name) => h('li', h('span.step-bar'), h('span.step-name', name))),
  );
}

/** Nothing of your own in progress: what Orders is for, and the way to start. */
function welcome({ hasPast, large = false }) {
  return h(
    `div.empty${large ? '' : '.small'}`,
    h('span.empty-icon', icon('box')),
    h('h2', hasPast ? 'Nothing in progress' : 'No requests yet'),
    h('p', 'Need a part or supplies? Make a request. It goes to the approver you choose, then to the admins who buy it, and you can follow it here until it reaches you.'),
    sampleSteps(),
    h('button.btn.primary', { type: 'button', onclick: () => emit('navigate', 'orders/new') }, icon('plus'), 'New request'),
  );
}

const myRequests = () => [...state.requests.values()].filter((r) => r.roles.owner);

function mineList({ beside = false } = {}) {
  const mine = myRequests();
  const open = mine.filter((r) => !r.closed);
  const parts = [];
  if (!state.me.custom && !state.staff) {
    parts.push(
      h(
        'div.callout',
        icon('alert'),
        h('div', 'Set your real name before making a request, so approvers know who is asking. ', h('button.link-btn', { type: 'button', onclick: () => emit('rename') }, 'Set my name')),
      ),
    );
  }
  if (open.length === 0) {
    // Beside the list, the open area explains; the list itself stays short.
    parts.push(
      beside
        ? h('p.muted.list-empty', mine.length ? 'Nothing in progress.' : 'No requests yet.')
        : welcome({ hasPast: mine.length > 0 }),
    );
  } else {
    parts.push(
      group('Needs you', open.filter(needsMe), { showRequester: false }),
      group('In progress', open.filter((r) => !needsMe(r)), { showRequester: false }),
    );
  }
  parts.push(finishedGroup((r) => r.roles.owner, { showRequester: false }));
  if (!state.staff) {
    parts.push(
      h('p.list-foot', 'Approver or admin? ', h('button.link-btn', { type: 'button', onclick: () => emit('staff-signin') }, 'Sign in')),
    );
  }
  return parts;
}

function approveList() {
  const mine = [...state.requests.values()].filter((r) => r.roles.approver);
  return [
    filterBox(),
    group('Waiting for your decision', mine.filter((r) => r.status === 'pending'), {}, 'Nothing is waiting for you.'),
    group('Decided by you, still in progress', mine.filter((r) => r.status !== 'pending' && !r.closed)),
    finishedGroup((r) => r.roles.approver, {}),
  ];
}

function buyList() {
  const all = [...state.requests.values()].filter((r) => r.roles.admin && !r.closed);
  const by = (status) => all.filter((r) => r.status === status);
  return [
    filterBox(),
    group('Ready to order', by('approved'), {}, 'Nothing new to order.'),
    group('Problems reported', by('problem')),
    group('Ordered or bought', by('ordered')),
    group('Shipped', by('shipped')),
    group('Arrived, waiting for the requester', by('arrived')),
    group('On hold', by('on_hold')),
    finishedGroup((r) => r.roles.admin, {}),
  ];
}

function listBody(tab, options) {
  const contents = { mine: mineList, approve: approveList, buy: buyList }[tab] ?? mineList;
  return [isNarrow() ? chips(tab) : null, contents(options)];
}

/** Beside the list, before a request is picked. */
function placeholder() {
  const mine = myRequests();
  if (currentList() === 'mine' && !mine.some((r) => !r.closed)) return welcome({ hasPast: mine.length > 0, large: true });
  return h(
    'div.empty',
    h('span.empty-icon', icon('box')),
    h('h2', 'Pick a request'),
    h('p', 'Its details, its steps and its comments open here.'),
  );
}

// -------------------------------------------------------------- team & log

function teamTab() {
  const rows = state.roster.map((member) =>
    h(
      'div.team-row',
      h('span.nav-icon', icon('shield')),
      h(
        'div.team-text',
        h('b', member.name, member.id === state.staff?.id ? ' (you)' : ''),
        h('small', [member.approver && 'Approver', member.admin && 'Admin'].filter(Boolean).join(' · ')),
      ),
      h('button.btn.small', { type: 'button', onclick: () => editStaffDialog(member) }, 'Change'),
      h('button.btn.small', { type: 'button', onclick: () => resetPinDialog(member) }, 'New PIN'),
      h('button.icon-btn.danger', { type: 'button', title: `Remove ${member.name}`, 'aria-label': `Remove ${member.name}`, onclick: () => removeStaff(member) }, icon('trash')),
    ),
  );
  return [
    h(
      'div.section-head',
      h('p.muted', 'Approvers decide on requests sent to them. Admins order approved requests, keep them up to date, and manage this list.'),
      h('button.btn.primary.small', { type: 'button', onclick: addStaffDialog }, icon('plus'), 'Add person'),
    ),
    h('div.team-list', rows),
    h('p.muted', 'Every change here is recorded in the log.'),
  ];
}

async function loadLog(more = false) {
  try {
    const before = more ? logView.entries[logView.entries.length - 1]?.seq ?? '' : '';
    const data = await api('GET', `/api/log?limit=100&q=${encodeURIComponent(logView.query)}&before=${before}`);
    logView.entries = more ? [...logView.entries, ...data.entries] : data.entries;
    logView.hasMore = data.hasMore;
    logView.problem = data.problem;
    logView.loaded = true;
  } catch (err) {
    toastError(err);
  }
  if (route === 'orders/log') renderOrders();
}

let logTimer = null;

function logTab() {
  const search = h('input.input.list-filter', {
    type: 'search',
    value: logView.query,
    placeholder: 'Search the log: a name, a request number, a word',
    'aria-label': 'Search the log',
    oninput: () => {
      logView.query = search.value;
      clearTimeout(logTimer);
      logTimer = setTimeout(async () => {
        await loadLog();
        const again = pane.querySelector('.list-filter');
        again?.focus();
        again?.setSelectionRange(again.value.length, again.value.length);
      }, 300);
    },
  });
  return [
    logView.problem
      ? h('div.callout.warn', icon('alert'), h('div', h('b', 'The log file was changed by hand: '), logView.problem))
      : h('p.muted', 'Every change to requests, approvers and admins, newest first. Entries cannot be changed or removed.'),
    h(
      'div.log-tools',
      h('div.filter-row', icon('search'), search),
      h('a.btn.small', { href: '/api/log.csv', download: '', title: 'Download the whole log as a spreadsheet (CSV)' }, icon('download'), h('span.btn-label-wide', 'Spreadsheet')),
    ),
    !logView.loaded
      ? h('p.muted', 'Loading…')
      : logView.entries.length === 0
        ? h('p.muted', 'Nothing found.')
        : h(
            'ol.log-list',
            logView.entries.map((e) =>
              h(
                'li',
                h(
                  'div.history-head',
                  h('b', e.by),
                  h('span.muted', ` · ${e.as}${deviceNote(e)}`),
                  h('time.muted', { title: formatFull(e.at) }, formatFull(e.at)),
                ),
                h('div', e.text),
                e.changes?.length
                  ? h('ul.changes', e.changes.map((c) => h('li', h('span.muted', `${c.field}: `), `${describeValue(c.from)} → ${describeValue(c.to)}`)))
                  : null,
                e.note ? h('div.history-note', linkify(e.note)) : null,
              ),
            ),
          ),
    logView.hasMore ? h('div.finished-more', h('button.btn.small', { type: 'button', onclick: () => loadLog(true) }, 'Show older')) : null,
  ];
}

// -------------------------------------------------------------------- form

async function loadDepartments() {
  if (departments) return departments;
  try {
    departments = (await api('GET', '/api/requests/departments')).departments;
  } catch {
    departments = [];
  }
  return departments;
}

function formView(existing) {
  const v = existing ?? {};
  let kind = v.kind ?? 'online';
  const error = h('div.form-error', { hidden: true, role: 'alert' });
  const approvers = state.roster.filter((m) => m.approver && m.id !== state.staff?.id);

  const input = (props) => h('input.input', { autocomplete: 'off', ...props });
  const nameInput = !state.me.custom && !state.staff ? input({ type: 'text', required: true, maxLength: 32, placeholder: 'Your real name' }) : null;
  const link = input({ type: 'url', value: v.link ?? '', placeholder: 'https://…', inputMode: 'url' });
  const title = input({ type: 'text', value: v.title ?? '', maxLength: 200, required: true });
  const linkNote = h('small');
  const specs = h('textarea.input', { rows: 3, maxLength: 4000, placeholder: 'Size, model, part number, colour…' }, v.specs ?? '');
  const shop = input({ type: 'text', value: v.shop ?? '', maxLength: 200, placeholder: 'Optional' });
  const quantity = input({ type: 'number', value: v.quantity ?? 1, min: '0', step: 'any', required: true, inputMode: 'decimal' });
  const unit = input({ type: 'text', value: v.unit ?? '', maxLength: 20, placeholder: 'pcs, m, kg…' });
  const department = input({ type: 'text', value: v.department ?? localStorage.getItem('ls.department') ?? '', maxLength: 60, required: true, list: 'department-list' });
  const neededBy = input({ type: 'date', value: v.neededBy ?? '' });
  const urgent = h('input', { type: 'checkbox', checked: Boolean(v.urgent) });
  const estPrice = input({ type: 'text', value: v.estPrice ?? '', inputMode: 'decimal', placeholder: 'Optional' });
  const reason = h('textarea.input', { rows: 3, maxLength: 2000, placeholder: 'What it is for. Helps the approver decide.' }, v.reason ?? '');
  const approver = h(
    'select.input',
    { required: true },
    h('option', { value: '' }, approvers.length ? 'Choose who approves this' : 'No approvers yet'),
    approvers.map((m) => h('option', { value: m.id, selected: m.id === (v.approver?.id ?? localStorage.getItem('ls.approver')) }, m.name)),
  );
  const files = h('input', { type: 'file', multiple: true, hidden: true });
  const fileList = h('div.form-files');
  let picked = [];
  const showFiles = () =>
    setChildren(
      fileList,
      picked.map((file, index) =>
        h(
          'div.chip',
          h('span.chip-thumb', icon('file')),
          h('div.chip-text', h('div.chip-name', file.name), h('div.chip-size', formatBytes(file.size))),
          h('button.icon-btn', { type: 'button', 'aria-label': `Remove ${file.name}`, onclick: () => { picked.splice(index, 1); showFiles(); } }, icon('x')),
        ),
      ),
    );
  files.addEventListener('change', () => {
    picked = [...picked, ...files.files];
    files.value = '';
    showFiles();
  });

  const datalist = h('datalist', { id: 'department-list' });
  loadDepartments().then((names) => setChildren(datalist, names.map((n) => h('option', { value: n }))));

  // The product name and picture, read from the link when the shop allows it.
  let imageToken = null; // a newly looked-up picture
  let removeImage = false;
  const picture = h('div.form-picture');
  const showPicture = () => {
    const src = imageToken ? `/api/link-preview/${imageToken}` : !removeImage && v.image ? v.image : null;
    picture.hidden = !src || kind !== 'online';
    setChildren(
      picture,
      src ? h('img', { src, alt: 'Product picture' }) : null,
      h('button.btn.small', { type: 'button', onclick: () => { imageToken = null; removeImage = true; showPicture(); } }, icon('x'), 'Remove picture'),
    );
  };
  let lookedUp = v.link ?? '';
  let lookup = 0;
  const lookUp = async () => {
    const url = link.value.trim();
    if (!/^https?:\/\/\S+\.\S+/i.test(url) || url === lookedUp || kind !== 'online') return;
    lookedUp = url;
    const mine = ++lookup;
    linkNote.textContent = 'Looking up the product…';
    let found;
    try {
      found = await api('POST', '/api/link-preview', { url });
    } catch (err) {
      found = { problem: err.message };
    }
    if (mine !== lookup || link.value.trim() !== url) return;
    if (found.title && !title.value.trim()) title.value = found.title;
    if (found.image) {
      imageToken = found.image;
      removeImage = false;
    }
    showPicture();
    linkNote.textContent = found.title
      ? 'Name and picture taken from the link. Change the name if it is not right.'
      : `${found.problem ?? 'Could not read that page.'} Type the name below.`;
  };
  link.addEventListener('change', lookUp);
  link.addEventListener('paste', () => setTimeout(lookUp, 0));

  const onlineOnly = [h('label.field', h('span', 'Product link'), link, linkNote), picture];
  const marketOnly = [h('label.field', h('span', 'Suggested shop'), shop, h('small', 'Where it can be found, if you know.'))];
  const titleField = h('label.field', h('span.title-label', 'Product name'), title);
  const kindSwitch = h('div.seg.kind-seg', { role: 'group', 'aria-label': 'Where to buy' });
  const applyKind = () => {
    setChildren(
      kindSwitch,
      [['online', 'Online', 'globe'], ['market', 'Local market', 'bag']].map(([key, label, ic]) =>
        h('button', { type: 'button', 'aria-pressed': String(key === kind), onclick: () => { kind = key; applyKind(); } }, icon(ic), label),
      ),
    );
    for (const el of onlineOnly) el.hidden = kind !== 'online';
    for (const el of marketOnly) el.hidden = kind !== 'market';
    showPicture();
    titleField.querySelector('.title-label').textContent = kind === 'online' ? 'Product name' : 'What is needed';
    link.required = kind === 'online';
  };
  applyKind();

  const submit = h('button.btn.primary', { type: 'submit', disabled: approvers.length === 0 }, existing ? (existing.status === 'changes' ? 'Send again' : 'Save changes') : 'Send for approval');
  const form = h(
    'form.req-form',
    {
      onsubmit: async (event) => {
        event.preventDefault();
        error.hidden = true;
        submit.disabled = true;
        try {
          if (nameInput) {
            const { me } = await api('PATCH', '/api/me', { name: nameInput.value });
            state.me = me;
            state.devices.set(me.id, me);
            emit('people');
          }
          const body = {
            kind,
            link: kind === 'online' ? link.value : '',
            title: title.value,
            specs: specs.value,
            shop: kind === 'market' ? shop.value : '',
            quantity: quantity.value,
            unit: unit.value,
            department: department.value,
            neededBy: neededBy.value,
            urgent: urgent.checked,
            estPrice: estPrice.value,
            reason: reason.value,
            approverId: approver.value,
            ...(kind === 'online' && imageToken ? { imageToken } : {}),
            ...(removeImage || (kind === 'market' && v.image) ? { removeImage: true } : {}),
          };
          const { request } = existing
            ? await api('PATCH', `/api/requests/${existing.id}`, body)
            : await api('POST', '/api/requests', body);
          localStorage.setItem('ls.department', department.value.trim());
          localStorage.setItem('ls.approver', approver.value);
          departments = null;
          upsertRequest(request);
          if (picked.length) {
            startShare({ channel: `req:${request.id}`, entries: picked.map((file) => ({ file, path: file.name })), text: '', expiresIn: 'forever' });
          }
          toast({ title: existing ? 'Request updated' : `Request #${request.number} sent to ${request.approver.name}`, timeout: 4000 });
          closeForm(`req:${request.id}`);
        } catch (err) {
          error.textContent = err.message;
          error.hidden = false;
          submit.disabled = false;
          error.scrollIntoView({ block: 'nearest' });
        }
      },
    },
    existing?.status === 'changes' && existing.last?.note
      ? h('div.callout.warn', icon('alert'), h('div', h('b', `${existing.last.by} asked for changes: `), existing.last.note))
      : null,
    nameInput ? h('label.field', h('span', 'Your name'), nameInput, h('small', 'Shown to the approver and admins. Set once on this device.')) : null,
    h('div.field', h('span', 'Where should it be bought?'), kindSwitch),
    onlineOnly,
    titleField,
    h('label.field', h('span', 'Details'), specs),
    marketOnly,
    h('div.field-row', h('label.field', h('span', 'Quantity'), quantity), h('label.field', h('span', 'Unit'), unit)),
    h('label.field', h('span', 'Department'), department, datalist),
    h('div.field-row', h('label.field', h('span', 'Needed by'), neededBy), h('label.check.urgent-check', urgent, h('span', h('b', 'Urgent'), h('small', 'Needed as soon as possible')))),
    h('label.field', h('span', `Estimated price, in total${state.app.currency ? ` (${state.app.currency})` : ''}`), estPrice),
    h('label.field', h('span', 'Why it is needed'), reason),
    h('label.field', h('span', 'Approver'), approver, approvers.length ? null : h('small', 'Nobody can approve requests yet. Ask whoever runs Pigeon to add an approver.')),
    existing
      ? null
      : h(
          'div.field',
          h('span', 'Photos or documents (optional)'),
          h('div', h('button.btn.small', { type: 'button', onclick: () => files.click() }, icon('paperclip'), 'Add files')),
          files,
          fileList,
          h('small', 'For example a photo of the old part, or a quote. They are added to the request’s comments.'),
        ),
    error,
    h(
      'div.form-actions',
      h('button.btn', { type: 'button', onclick: () => closeForm(existing ? `req:${existing.id}` : 'orders') }, 'Cancel'),
      submit,
    ),
  );
  if (!isCoarse()) queueMicrotask(() => (nameInput ?? (kind === 'online' ? link : title)).focus());
  return form;
}

// ------------------------------------------------------------------ render

export function renderOrders() {
  const [, tab, id] = route.split('/');
  syncListPane(route);
  renderHeader();
  let body;
  if (tab === 'new') body = formView(null);
  else if (tab === 'edit') {
    const request = state.requests.get(id);
    body = request?.actions.includes('edit')
      ? formView(request)
      : h('div.empty', h('h2', 'This request can no longer be changed'), h('button.btn', { type: 'button', onclick: () => emit('navigate', 'orders') }, 'Back to Orders'));
  } else if (TOOLS.has(tab)) {
    body = { spending: renderSpending, log: logTab, team: teamTab }[tab]();
  } else {
    body = listPane.hidden ? listBody(tab) : placeholder();
  }
  setChildren(pane, h(`div.orders-inner${TOOLS.has(tab) ? '.wide' : ''}`, body));
}

/** The admin views change when someone signs in or out. */
export function resetOrdersCache() {
  forgetSpending();
  finished.loaded = false;
  logView.loaded = false;
  logView.entries = [];
}
