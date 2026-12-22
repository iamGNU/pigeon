// The card at the top of a purchase request's thread: what is wanted, how far
// it got, the buttons for the next steps, and the full history.
import { h, formatFull, timeAgo, linkify, isCoarse, copyText } from './util.js';
import { icon } from './icons.js';
import { state, emit } from './state.js';
import { api } from './api.js';
import { formDialog } from './dialogs.js';
import { toast } from './toast.js';
import { openMenu } from './menu.js';
import {
  money, quantityText, formatDate, tone, milestones, ACTION_LABELS, mainAction, upsertRequest,
} from './orders-data.js';

const cards = new Map(); // request id -> { el, version, historyOpen }

const ROLE_WORDS = { requester: 'requester', approver: 'approver', admin: 'admin', server: 'server' };

export function statusChip(request) {
  return h(`span.status-chip.tone-${tone(request.status)}`, request.statusLabel);
}

/** The product picture when there is one, otherwise the online or local-market icon. */
export function requestBadge(request, { large = false } = {}) {
  if (!request.image) return kindIcon(request);
  const img = h('img', { src: request.image, alt: '', loading: 'lazy', decoding: 'async' });
  return large
    ? h('a.req-picture.large', { href: request.image, target: '_blank', rel: 'noopener', title: 'Open the picture' }, img)
    : h('span.req-picture', img);
}

export function kindIcon(request) {
  return h(
    `span.kind-icon.kind-${request.kind}`,
    { title: request.kind === 'online' ? 'Bought online' : 'Bought at a local market' },
    icon(request.kind === 'online' ? 'globe' : 'bag'),
  );
}

function progress(request) {
  const { names, reached } = milestones(request);
  const stopped = ['rejected', 'cancelled'].includes(request.status);
  const trouble = request.status === 'problem' || request.status === 'on_hold';
  const finished = request.status === 'received';
  return h(
    `ol.steps${stopped ? '.stopped' : ''}`,
    { 'aria-label': `Progress: ${request.statusLabel}` },
    names.map((name, index) => {
      const done = index < reached || (index === reached && finished);
      const now = index === reached && !finished;
      return h(
        `li${done ? '.done' : ''}${now ? `.now${trouble || stopped ? '.trouble' : ''}` : ''}`,
        { 'aria-current': now ? 'step' : null },
        h('span.step-bar'),
        h('span.step-name', name),
      );
    }),
  );
}

function row(label, value) {
  if (value === null || value === undefined || value === '') return null;
  return h('div.fact', h('dt', label), h('dd', value));
}

function externalLink(url, text = url) {
  return h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, text, ' ', icon('external'));
}

function hostOf(url) {
  try {
    return new URL(url).host.replace(/^www\./, '');
  } catch {
    return url;
  }
}

function details(request) {
  const p = request.purchase;
  const wanted = h(
    'dl.facts',
    row('Quantity', quantityText(request)),
    row('Estimated price', request.estPrice !== null ? money(request.estPrice) : null),
    row('Needed by', request.neededBy ? `${formatDate(request.neededBy)}${request.urgent ? ' · urgent' : ''}` : request.urgent ? 'Urgent' : null),
    row('Where to buy', request.link ? externalLink(request.link, hostOf(request.link)) : request.shop || null),
    row('Approver', `${request.approver.name}${request.approver.active ? '' : ' (no longer an approver)'}`),
    row('Department', request.department),
  );
  const blocks = [wanted];
  if (request.specs) blocks.push(h('div.fact-block', h('div.fact-label', 'Details'), h('div.fact-text', linkify(request.specs))));
  if (request.reason) blocks.push(h('div.fact-block', h('div.fact-label', 'Why it is needed'), h('div.fact-text', linkify(request.reason))));
  if (p) {
    blocks.push(
      h(
        'div.fact-block',
        h('div.fact-label', request.kind === 'market' ? 'Bought' : 'Order'),
        h(
          'dl.facts',
          row(request.kind === 'market' ? 'Shop' : 'Ordered from', p.vendor || p.shop),
          row('Order number', p.orderNo || null),
          row('Price paid', money(p.price)),
          row('Expected', p.expectedDate ? formatDate(p.expectedDate) : null),
          row('Tracking', p.trackingUrl ? externalLink(p.trackingUrl, hostOf(p.trackingUrl)) : null),
          row('By', p.by ? `${p.by} · ${formatFull(p.at)}` : null),
        ),
      ),
    );
  }
  if (request.arrival) {
    blocks.push(
      h(
        'div.fact-block',
        h('div.fact-label', 'Arrived'),
        h('dl.facts', row('Kept at', request.arrival.location || null), row('When', formatFull(request.arrival.at))),
      ),
    );
  }
  return blocks;
}

/** The newest note, when it matters to the person looking (a reason, a problem). */
function callout(request) {
  const last = request.last;
  if (request.status === 'on_hold' && request.hold?.reason) {
    return h('div.callout', icon('clock'), h('div', h('b', 'On hold: '), request.hold.reason));
  }
  if (!last?.note || last.action === 'request.commented') return null;
  const important = ['changes', 'rejected', 'problem', 'cancelled'].includes(request.status);
  return h(
    `div.callout${important ? '.warn' : ''}`,
    icon(important ? 'alert' : 'list'),
    h('div', h('b', `${last.by}: `), linkify(last.note)),
  );
}

const DANGER = new Set(['reject', 'cancel', 'withdraw', 'problem']);

/** The one next step as a button; every other step, the history and the link in a menu. */
function actionButtons(request, entry) {
  const main = mainAction(request);
  const others = request.actions.filter((action) => action !== main);
  const link = `${location.origin}${location.pathname}#req:${request.id}`;
  // Built when opened, so "Show history" or "Hide history" is right.
  const choices = () => [
    ...others.map((action) => ({
      label: ACTION_LABELS[action] ?? action,
      danger: DANGER.has(action),
      onSelect: () => runAction(request, action),
    })),
    others.length && '-',
    {
      label: entry.historyOpen ? 'Hide history' : 'Show history',
      icon: 'clock',
      onSelect: () => {
        entry.historyOpen = !entry.historyOpen;
        entry.toggleHistory?.();
      },
    },
    {
      label: 'Copy link',
      icon: 'link',
      onSelect: async () => {
        const ok = await copyText(link);
        toast({ title: ok ? 'Link copied' : 'Could not copy', kind: ok ? 'info' : 'error', timeout: 2000 });
      },
    },
  ];
  return [
    main
      ? h('button.btn.primary.main-step', { type: 'button', onclick: () => runAction(request, main) }, ACTION_LABELS[main] ?? main)
      : null,
    h(
      'button.icon-btn.outline',
      {
        type: 'button',
        title: 'More',
        'aria-label': 'More actions',
        'aria-haspopup': 'menu',
        onclick: (event) => openMenu(event.currentTarget, choices(), { label: `Request #${request.number}`, align: 'end' }),
      },
      icon('more'),
    ),
  ];
}

/** For people with nothing to do: who the request is waiting for. */
function nextUp(request) {
  if (mainAction(request)) return null;
  const waiting = whoIsNext(request);
  return waiting ? h('div.next-up', icon('clock'), waiting) : null;
}

/** For people with nothing to do: who the request is waiting for. */
function whoIsNext(request) {
  switch (request.status) {
    case 'pending':
      return `Waiting for ${request.approver.name} to approve it.`;
    case 'changes':
      return `Waiting for ${request.requester.name} to make changes.`;
    case 'approved':
      return 'Approved. Waiting for an admin to order it.';
    case 'ordered':
      return request.kind === 'market' ? 'Bought. Waiting for it to reach the office.' : 'Ordered. Waiting for it to be shipped.';
    case 'shipped':
      return 'On its way.';
    case 'arrived':
      return `Arrived. Waiting for ${request.requester.name} to collect it.`;
    case 'problem':
      return 'Waiting for an admin to sort out the problem.';
    case 'on_hold':
      return 'On hold.';
    default:
      return null;
  }
}

function historyBlock(request, entry) {
  const body = h('div.history-body');
  const title = h('div.fact-label', 'History');
  const block = h('div.history', { hidden: !entry.historyOpen }, title, body);
  entry.toggleHistory = () => {
    block.hidden = !entry.historyOpen;
    fillHistory(request, body, entry);
    if (entry.historyOpen) block.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };
  if (entry.historyOpen) fillHistory(request, body, entry);
  return block;
}

/** " · on Anita's phone", when the device has a name of its own. */
export const deviceNote = (entry) => (entry.device && entry.device !== entry.by ? ` · on ${entry.device}` : '');

export function describeValue(value) {
  if (value === null || value === undefined || value === '') return '(none)';
  if (value === true) return 'yes';
  if (value === false) return 'no';
  return String(value);
}

async function fillHistory(request, body, entry) {
  if (!entry.historyOpen) return body.replaceChildren();
  if (!body.firstChild) body.replaceChildren(h('p.muted', 'Loading…'));
  let entries;
  try {
    ({ history: entries } = await api('GET', `/api/requests/${request.id}`));
  } catch (err) {
    body.replaceChildren(h('p.muted', err.message));
    return;
  }
  if (!entry.historyOpen) return;
  body.replaceChildren(
    h(
      'ol.history-list',
      entries.map((e) =>
        h(
          'li',
          h(
            'div.history-head',
            h('b', e.by),
            h('span.muted', ` · ${ROLE_WORDS[e.as] ?? e.as}${deviceNote(e)}`),
            h('time.muted', { title: formatFull(e.at) }, timeAgo(e.at)),
          ),
          h('div', e.text),
          e.changes?.length
            ? h(
                'ul.changes',
                e.changes
                  .filter((c) => e.action !== 'request.created' || c.to !== null)
                  .map((c) =>
                    h(
                      'li',
                      h('span.muted', `${c.field}: `),
                      e.action === 'request.created' ? describeValue(c.to) : `${describeValue(c.from)} → ${describeValue(c.to)}`,
                    ),
                  ),
              )
            : null,
          e.note ? h('div.history-note', linkify(e.note)) : null,
        ),
      ),
    ),
  );
}

/** The card for the top of a request's thread. Reused while the request is unchanged. */
export function requestCard(request) {
  const version = JSON.stringify(request); // any change at all redraws the card
  let entry = cards.get(request.id);
  if (entry?.version === version) return entry.el;
  entry = { version, historyOpen: entry?.historyOpen ?? false, el: null };
  const asked = request.roles.owner ? 'Asked by you' : `Asked by ${request.requester.name}`;
  entry.el = h(
    'section.req-card',
    h(
      'div.req-top',
      h('span.req-num', `#${request.number}`),
      statusChip(request),
      request.urgent ? h('span.urgent-chip', 'Urgent') : null,
      h('span.spacer'),
      actionButtons(request, entry),
    ),
    h(
      'div.req-card-head',
      request.image ? requestBadge(request, { large: true }) : null,
      h(
        'div.req-card-title',
        h('h2', request.title),
        h('div.muted', `${asked} · ${request.department} · ${formatFull(request.createdAt)} · ${request.kind === 'online' ? 'online' : 'local market'}`),
      ),
    ),
    progress(request),
    callout(request),
    nextUp(request),
    h('div.req-facts', details(request)),
    historyBlock(request, entry),
    h('div.thread-title', 'Comments'),
  );
  cards.set(request.id, entry);
  return entry.el;
}

// ------------------------------------------------------------------ steps

function noteField(label, required, placeholder = '') {
  const input = h('textarea.input.note', { rows: 3, maxLength: 2000, required, placeholder });
  return { input, el: h('label.field', h('span', label), input) };
}

function textField(label, { value = '', required = false, type = 'text', placeholder = '', inputMode } = {}) {
  const input = h('input.input', { type, value: value ?? '', required, placeholder, inputMode, autocomplete: 'off' });
  return { input, el: h('label.field', h('span', label), input) };
}

function purchaseFields(request, current = {}) {
  const fields = {};
  const els = [];
  if (request.kind === 'online') {
    fields.vendor = textField('Ordered from', { value: current.vendor, required: true, placeholder: 'Website or seller' });
    fields.orderNo = textField('Order number (optional)', { value: current.orderNo });
  } else {
    fields.shop = textField('Shop', { value: current.shop ?? request.shop, required: true, placeholder: 'Where it was bought' });
  }
  fields.price = textField(`Price paid, in total (${state.app.currency || 'amount'})`, {
    value: current.price ?? '',
    required: true,
    inputMode: 'decimal',
    placeholder: request.estPrice !== null ? `Estimate was ${money(request.estPrice)}` : '',
  });
  if (request.kind === 'online') {
    fields.expectedDate = textField('Expected delivery (optional)', { value: current.expectedDate, type: 'date' });
    fields.trackingUrl = textField('Tracking link (optional)', { value: current.trackingUrl, type: 'url', placeholder: 'https://' });
  }
  for (const f of Object.values(fields)) els.push(f.el);
  const values = () => Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, f.input.value]));
  return { els, values };
}

async function send(request, action, body) {
  const { request: updated } = await api('POST', `/api/requests/${request.id}/steps/${action}`, body);
  upsertRequest(updated);
}

/** Opens what a step needs: a note, order details, or just a confirmation. */
export function runAction(request, action) {
  const title = `${ACTION_LABELS[action]}: #${request.number}`;
  switch (action) {
    case 'edit':
      return emit('navigate', `orders/edit/${request.id}`);
    case 'move':
      return moveDialog(request);
    case 'order':
    case 'edit-purchase': {
      const purchase = purchaseFields(request, action === 'edit-purchase' ? request.purchase ?? {} : {});
      const note = noteField('Note (optional)', false);
      return formDialog({
        title,
        intro:
          action === 'order'
            ? request.kind === 'market'
              ? 'Record where it was bought and what it cost. You can add a photo of the bill in the comments.'
              : 'Record where it was ordered and what it cost. You can add the invoice in the comments.'
            : null,
        fields: action === 'order' ? [...purchase.els, note.el] : purchase.els,
        submitLabel: action === 'order' ? (request.kind === 'market' ? 'Mark as bought' : 'Mark as ordered') : 'Save',
        onSubmit: () => send(request, action, { ...purchase.values(), note: note.input.value }),
      });
    }
    case 'ship': {
      const tracking = textField('Tracking link (optional)', { value: request.purchase?.trackingUrl, type: 'url', placeholder: 'https://' });
      const expected = textField('Expected delivery (optional)', { value: request.purchase?.expectedDate, type: 'date' });
      const note = noteField('Note (optional)', false);
      return formDialog({
        title,
        fields: [tracking.el, expected.el, note.el],
        submitLabel: 'Mark as shipped',
        onSubmit: () => send(request, action, { trackingUrl: tracking.input.value, expectedDate: expected.input.value, note: note.input.value }),
      });
    }
    case 'arrive': {
      const location = textField('Where it is kept (optional)', { placeholder: 'For example: Stores, shelf B' });
      const note = noteField('Note (optional)', false);
      return formDialog({
        title,
        intro: `${request.requester.name} will be told it is here and asked to confirm when they have it.`,
        fields: [location.el, note.el],
        submitLabel: 'Mark as arrived',
        onSubmit: () => send(request, action, { location: location.input.value, note: note.input.value }),
      });
    }
    default: {
      const needsNote = ['reject', 'ask-changes', 'problem', 'hold', 'cancel'].includes(action);
      const prompts = {
        approve: ['Note (optional)', ''],
        reject: ['Why is it rejected?', 'The requester will see this.'],
        'ask-changes': ['What should be changed?', 'For example: get the 3/8" size instead.'],
        withdraw: ['Note (optional)', ''],
        handover: ['Note (optional)', 'For example: given to them at the front desk.'],
        confirm: ['Note (optional)', ''],
        problem: ['What is wrong?', 'For example: wrong size, damaged, missing parts.'],
        reorder: ['Note (optional)', ''],
        hold: ['Why is it on hold?', 'The requester will see this.'],
        resume: ['Note (optional)', ''],
        cancel: ['Why is it cancelled?', 'The requester will see this.'],
      };
      const [label, placeholder] = prompts[action] ?? ['Note (optional)', ''];
      const note = noteField(label, needsNote, placeholder);
      const intros = {
        approve: `It goes to the admins to be ${request.kind === 'market' ? 'bought' : 'ordered'}.`,
        withdraw: 'The request is closed. You can make a new one at any time.',
        confirm: 'This closes the request.',
        handover: `Use this when ${request.requester.name} has it but did not confirm in Pigeon. It closes the request.`,
        reorder: 'It goes back to the admins to be ordered again.',
      };
      return formDialog({
        title,
        intro: intros[action] ?? null,
        fields: note.el,
        submitLabel: ACTION_LABELS[action],
        onSubmit: () => send(request, action, { note: note.input.value }),
      });
    }
  }
}

function moveDialog(request) {
  const people = [...state.devices.values()].sort((a, b) => a.name.localeCompare(b.name));
  const select = h(
    'select.input',
    { required: true },
    h('option', { value: '' }, 'Choose a person'),
    people.map((d) => h('option', { value: d.id }, `${d.name} · ${d.kind}`)),
  );
  formDialog({
    title: `Move #${request.number} to another person`,
    intro: 'Use this when the requester changed phone or computer and cannot see their request. The new device becomes the requester.',
    fields: h('label.field', h('span', 'Move to'), select),
    submitLabel: 'Move',
    onSubmit: async () => {
      if (!select.value) throw new Error('Choose a person.');
      const { request: updated } = await api('POST', `/api/requests/${request.id}/move`, { deviceId: select.value });
      upsertRequest(updated);
    },
  });
  if (!isCoarse()) select.focus();
}
