import {
  $, h, avatar, formatBytes, formatClock, formatFull, formatDay, sameDay, expiryText, timeAgo,
  plural, linkify, copyText, fileIcon, fileUrl, isNarrow, isWide, setChildren,
} from './util.js';
import { openMenu } from './menu.js';
import { openPlaces, othersUnread } from './sidebar.js';
import { icon } from './icons.js';
import { state, emit, channelInfo } from './state.js';
import { api } from './api.js';
import { toast, toastError } from './toast.js';
import { confirmDialog } from './dialogs.js';
import { openPreview } from './preview.js';
import { cancelShare, retryShare, speedOf } from './uploads.js';
import { requestCard } from './request-card.js';

const feedEl = $('feed');
const inner = $('feed-inner');
const jumpBtn = $('btn-jump');

const NEAR_BOTTOM_PX = 80;
const TILE_MAX_BYTES = 25 * 1024 * 1024; // larger pictures are listed, not shown inline
const COMPACT_OVER = 12; // more files than this are folded away behind a button
const ROWS_SHOWN_MAX = 300;

const itemEls = new Map(); // item id -> element, reused so pictures do not reload
const jobEls = new Map(); // upload job id -> { el, bar, title, status, actions }
let pinned = true; // is the feed scrolled to the bottom?

export const isPinned = () => pinned;

function measurePinned() {
  pinned = feedEl.scrollHeight - feedEl.scrollTop - feedEl.clientHeight < NEAR_BOTTOM_PX;
  return pinned;
}

export function scrollToBottom() {
  feedEl.scrollTop = feedEl.scrollHeight;
  pinned = true;
  jumpBtn.hidden = true;
}

/** Item elements show names and colours; call this when those change. */
export function forgetItemElements() {
  itemEls.clear();
}

// ------------------------------------------------------------------ header

/** "< Orders": the way back from a request, a form or an admin page. */
export function backButton(label, onclick) {
  return h('button.back-btn', { type: 'button', onclick }, icon('back'), h('span', label));
}

export function renderHeader() {
  const head = $('main-head');
  const info = channelInfo(state.current);
  if (!info) return;
  head.hidden = false;

  if (info.type === 'request') {
    // The request says what it is; beside the list of requests there is no header at all.
    head.hidden = isWide();
    head.replaceChildren(backButton('Orders', () => emit('navigate', 'orders')));
    return;
  }

  let sub;
  if (info.type === 'dm') {
    const { person } = info;
    sub = person.online
      ? `Online now · only the two of you see this`
      : `Last seen ${timeAgo(person.lastSeen)} · they get it when they open Pigeon`;
  } else if (info.type === 'room') {
    sub = info.room.locked ? 'Room with a PIN · only people who entered it see this' : 'Room · open to everyone';
  } else {
    sub = 'Everyone in the office sees this';
  }

  // On a phone the title opens the list of places.
  const title = isNarrow()
    ? h(
        'button.head-switch',
        {
          type: 'button',
          'aria-haspopup': 'menu',
          'aria-label': `${info.title}. Switch to another place`,
          onclick: (event) => openPlaces(event.currentTarget),
        },
        h('h1.head-title', info.title),
        icon('chevron-down'),
        othersUnread() ? h('span.unread-dot', { title: 'Unread in other places' }) : null,
      )
    : h('h1.head-title', info.title);

  setChildren(head,
    info.type === 'dm' ? avatar(info.person, { large: true, dot: true }) : null,
    h('div.head-text', title, h('div.head-sub', sub)),
    info.type === 'room' && info.room.mine
      ? h(
          'button.icon-btn',
          {
            type: 'button',
            title: 'More',
            'aria-label': `More for ${info.title}`,
            'aria-haspopup': 'menu',
            onclick: (event) =>
              openMenu(event.currentTarget, [{ label: 'Delete this room', icon: 'trash', danger: true, onSelect: () => deleteRoom(info.room) }], {
                label: info.title,
                align: 'end',
              }),
          },
          icon('more'),
        )
      : null,
  );
}

async function deleteRoom(room) {
  const sure = await confirmDialog({
    title: `Delete ${room.name}?`,
    message: 'The room and everything shared in it will be removed for everyone. This cannot be undone.',
    confirmLabel: 'Delete room',
    danger: true,
  });
  if (!sure) return;
  try {
    await api('DELETE', `/api/rooms/${room.id}`);
  } catch (err) {
    toastError(err);
  }
}

// ------------------------------------------------------------- locked room

export function renderLocked(room) {
  const pin = h('input.input', {
    type: 'password',
    autocomplete: 'off',
    required: true,
    maxLength: 32,
    placeholder: 'Room PIN',
    'aria-label': 'Room PIN',
  });
  const error = h('div.form-error', { hidden: true, role: 'alert' });
  const button = h('button.btn.primary', { type: 'submit' }, 'Unlock');
  const form = h(
    'form',
    {
      onsubmit: async (event) => {
        event.preventDefault();
        error.hidden = true;
        button.disabled = true;
        try {
          const { room: joined } = await api('POST', `/api/rooms/${room.id}/join`, { pin: pin.value });
          state.rooms.set(joined.id, joined);
          emit('rooms');
          emit('reopen');
        } catch (err) {
          error.textContent = err.message;
          error.hidden = false;
          button.disabled = false;
          pin.select();
        }
      },
    },
    pin,
    button,
  );
  $('locked').replaceChildren(
    h('span.empty-icon', icon('lock')),
    h('h2', `${room.name} is locked`),
    h('p', 'Ask someone in this team for the PIN. You only need to enter it once on this device.'),
    form,
    error,
  );
  if (!window.matchMedia('(pointer: coarse)').matches) pin.focus();
}

// ------------------------------------------------------------------- items

function textBlock(text) {
  const block = h('div.item-text', linkify(text));
  const long = text.length > 900 || text.split('\n').length > 12;
  if (!long) return block;
  block.classList.add('clamped');
  const toggle = h(
    'button.text-toggle',
    {
      type: 'button',
      onclick: () => {
        const clamped = block.classList.toggle('clamped');
        toggle.textContent = clamped ? 'Show all' : 'Show less';
        measurePinned();
      },
    },
    'Show all',
  );
  return [block, toggle];
}

function fileRow(item, file) {
  const folder = file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/')) : '';
  return h(
    'div.file-row',
    fileIcon(file),
    h(
      'div.file-info',
      h('div.file-name', { title: file.path }, file.name),
      h('div.file-sub', formatBytes(file.size) + (folder ? ` · in ${folder}` : '')),
    ),
    h(
      'div.file-actions',
      file.preview
        ? h(
            'button.icon-btn',
            { type: 'button', title: 'Preview', 'aria-label': `Preview ${file.name}`, onclick: () => openPreview(item, file.id) },
            icon('eye'),
          )
        : null,
      h(
        'a.icon-btn',
        { href: fileUrl(file, { download: true }), download: file.name, title: 'Download', 'aria-label': `Download ${file.name}` },
        icon('download'),
      ),
    ),
  );
}

function tile(item, file, single) {
  const img = h('img', { src: fileUrl(file), alt: file.name, loading: 'lazy', decoding: 'async' });
  // A picture that loads later makes the feed taller; stay at the bottom if we were there.
  img.addEventListener('load', () => {
    if (pinned && inner.contains(img)) scrollToBottom();
  });
  return h(
    `button.tile${single ? '.single' : ''}`,
    { type: 'button', title: file.name, 'aria-label': `Preview ${file.name}`, onclick: () => openPreview(item, file.id) },
    img,
  );
}

function filesBlock(item) {
  const { files } = item;
  const total = files.reduce((sum, f) => sum + f.size, 0);
  const tops = new Set(files.map((f) => (f.path.includes('/') ? f.path.split('/')[0] : null)));
  const folderName = tops.size === 1 && !tops.has(null) ? [...tops][0] : null;
  const hasFolders = files.some((f) => f.path.includes('/'));
  const compact = hasFolders || files.length > COMPACT_OVER;
  const box = h('div.bundle');

  if (files.length > 1) {
    box.append(
      h(
        'div.bundle-head',
        icon(hasFolders ? 'folder' : 'paperclip'),
        h(
          'div.bundle-title',
          folderName ?? plural(files.length, 'file'),
          h('small', `${folderName ? `${plural(files.length, 'file')} · ` : ''}${formatBytes(total)}`),
        ),
      ),
    );
  }

  if (compact) {
    const rows = h('div', { hidden: true });
    const toggle = h(
      'button.show-all',
      {
        type: 'button',
        onclick: () => {
          if (!rows.childElementCount) {
            rows.append(...files.slice(0, ROWS_SHOWN_MAX).map((f) => fileRow(item, f)));
            if (files.length > ROWS_SHOWN_MAX) {
              rows.append(h('div.file-row', h('div.file-sub', `…and ${files.length - ROWS_SHOWN_MAX} more. Download all to get them.`)));
            }
          }
          rows.hidden = !rows.hidden;
          toggle.textContent = rows.hidden ? `Show the ${files.length} files` : 'Hide the files';
          measurePinned();
        },
      },
      `Show the ${files.length} files`,
    );
    box.append(toggle, rows);
    return box;
  }

  const pictures = files.filter((f) => f.preview === 'image' && f.size <= TILE_MAX_BYTES);
  if (pictures.length) {
    const single = files.length === 1;
    box.append(h('div.tiles', pictures.map((f) => tile(item, f, single))));
  }
  const listed = files.length === 1 ? files : files.filter((f) => !pictures.includes(f));
  box.append(...listed.map((f) => fileRow(item, f)));
  return box;
}

async function deleteItem(item) {
  const what = item.files.length ? plural(item.files.length, 'file') : 'this note';
  const sure = await confirmDialog({
    title: 'Delete this?',
    message: `You are about to remove ${what} for everyone who can see it.`,
    confirmLabel: 'Delete',
    danger: true,
  });
  if (!sure) return;
  try {
    await api('DELETE', `/api/items/${item.id}`);
    emit('item-gone', { id: item.id, channel: item.channel });
  } catch (err) {
    if (err.status === 404) emit('item-gone', { id: item.id, channel: item.channel });
    else toastError(err);
  }
}

/** What can be done with an item; shown when it is pointed at, pressed or tabbed to. */
function itemTools(item, mine) {
  const tools = h('span.item-tools');
  const many = item.files.length > 1;
  if (many) {
    tools.append(
      h(
        'a.tool-btn',
        { href: `/api/items/${item.id}/zip`, download: '', title: 'Download everything as one zip file' },
        icon('download'),
        h('span', `All ${item.files.length}`),
      ),
    );
  }
  const choices = [
    item.text && {
      label: 'Copy the text',
      icon: 'copy',
      onSelect: async () => {
        const ok = await copyText(item.text);
        toast({ title: ok ? 'Copied' : 'Could not copy', kind: ok ? 'info' : 'error', timeout: 2000 });
      },
    },
    item.files.length === 1 && item.files[0].preview && {
      label: 'Open',
      icon: 'eye',
      onSelect: () => openPreview(item, item.files[0].id),
    },
    item.files.length === 1 && {
      label: 'Download',
      icon: 'download',
      onSelect: () => {
        const file = item.files[0];
        h('a', { href: fileUrl(file, { download: true }), download: file.name }).click();
      },
    },
    mine && { label: 'Delete', icon: 'trash', danger: true, onSelect: () => deleteItem(item) },
  ].filter(Boolean);
  if (choices.length) {
    tools.append(
      h(
        'button.icon-btn.small',
        {
          type: 'button',
          title: 'More',
          'aria-label': 'More actions',
          'aria-haspopup': 'menu',
          onclick: (event) => openMenu(event.currentTarget, choices, { label: 'Actions', align: 'end' }),
        },
        icon('more'),
      ),
    );
  }
  return tools;
}

function buildItem(item) {
  const mine = item.sender === state.me.id;
  const sender = state.devices.get(item.sender) ?? { name: item.senderName || 'Someone', color: 9 };
  const tools = itemTools(item, mine);
  return h(
    'article.item',
    { dataset: { id: item.id } },
    avatar(sender, { large: true }),
    h(
      'div.item-body',
      h(
        'div.item-head',
        h('span.item-name', mine ? 'You' : sender.name),
        item.badge ? h(`span.role-tag.role-${item.badge.toLowerCase()}`, item.badge) : null,
        h('time.item-meta', { title: formatFull(item.createdAt), dateTime: new Date(item.createdAt).toISOString() }, formatClock(item.createdAt)),
        item.expiresAt ? h('span.item-meta.item-expiry', expiryText(item.expiresAt)) : null,
        tools,
      ),
      item.text ? textBlock(item.text) : null,
      item.files.length ? filesBlock(item) : null,
    ),
  );
}

function elementFor(item) {
  let el = itemEls.get(item.id);
  if (!el) itemEls.set(item.id, (el = buildItem(item)));
  return el;
}

// ------------------------------------------------------ uploads in progress

function duration(seconds) {
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))} s`;
  return `${Math.round(seconds / 60)} min`;
}

function jobTitle(job) {
  const count = job.entries.length;
  const info = channelInfo(job.channel);
  const where = info?.type === 'dm' ? ` to ${info.title}` : '';
  return count === 1 ? `Sending ${job.entries[0].file.name}${where}` : `Sending ${count} files${where}`;
}

function jobElement(job) {
  let parts = jobEls.get(job.id);
  if (!parts) {
    const bar = h('div');
    const title = h('div.out-title');
    const status = h('span.status');
    const actions = h('span');
    const el = h(
      'article.item.outgoing',
      avatar(state.me, { large: true }),
      h('div.item-body', h('div.bundle', title, h('div.progress', bar), h('div.out-row', status, actions))),
    );
    parts = { el, bar, title, status, actions, shown: null };
    jobEls.set(job.id, parts);
  }
  updateJob(job);
  return parts.el;
}

/** Refreshes the progress bar and status line of one upload. */
export function updateJob(job) {
  const parts = jobEls.get(job.id);
  if (!parts) return;
  const done = job.status === 'finishing';
  const percent = done ? 100 : job.total ? Math.min(100, (job.sent / job.total) * 100) : 0;
  parts.bar.style.width = `${percent}%`;
  parts.title.textContent = jobTitle(job);
  parts.el.classList.toggle('failed', job.status === 'failed');

  if (job.status === 'failed') {
    parts.status.textContent = job.error;
  } else if (done) {
    parts.status.textContent = 'Finishing…';
  } else {
    const speed = speedOf(job);
    let line = `${formatBytes(job.sent)} of ${formatBytes(job.total)}`;
    if (speed > 0) line += ` · ${formatBytes(speed)}/s · ${duration((job.total - job.sent) / speed)} left`;
    parts.status.textContent = line;
  }

  // Rebuild the buttons only when the state changes, so they stay clickable.
  if (parts.shown !== job.status) {
    parts.shown = job.status;
    if (job.status === 'failed') {
      parts.actions.replaceChildren(
        h('button.btn.small', { type: 'button', onclick: () => retryShare(job) }, 'Try again'),
        ' ',
        h('button.btn.small.ghost', { type: 'button', onclick: () => cancelShare(job) }, 'Dismiss'),
      );
    } else if (done) {
      parts.actions.replaceChildren();
    } else {
      parts.actions.replaceChildren(
        h('button.btn.small', { type: 'button', onclick: () => cancelShare(job) }, 'Cancel'),
      );
    }
  }
}

// -------------------------------------------------------------------- feed

function emptyState(key) {
  const info = channelInfo(key);
  if (info?.type === 'request') {
    return h(
      'p.thread-empty',
      'No comments yet. Ask a question, or add a photo, a quote or the bill. Everyone working on this request sees it.',
    );
  }
  if (info?.type === 'dm') {
    return h(
      'div.empty',
      h('span.empty-icon', icon('send')),
      h('h2', `Send something to ${info.title}`),
      h(
        'p',
        info.person.online
          ? 'Drop a file here, paste a screenshot, or type a note. They will see it right away.'
          : 'They are away right now. Whatever you send will be waiting when they open Pigeon.',
      ),
    );
  }
  if (info?.type === 'room') {
    return h(
      'div.empty',
      h('span.empty-icon', icon(info.room.locked ? 'lock' : 'hash')),
      h('h2', `Nothing in ${info.title} yet`),
      h('p', 'Drop a file here, paste a screenshot, or type a note to share it with this room.'),
    );
  }
  return h(
    'div.empty',
    h('span.empty-icon', icon('board')),
    h('h2', 'Nothing on the board yet'),
    h('p', 'Drop a file anywhere on this page, paste a screenshot with Ctrl+V, or type a note below. Everyone in the office will see it.'),
  );
}

/**
 * Draws the current channel.
 * @param {'bottom'|'top'|'keep'|'prepend'} mode  where to leave the scroll position:
 *   at the bottom, at the top, where it was (following the bottom if it was there),
 *   or on the same item after older ones were added above.
 */
export function renderFeed(mode = 'keep') {
  const key = state.current;
  const feed = state.feeds.get(key);
  const wasPinned = pinned;
  const top = feedEl.scrollTop;
  const fromBottom = feedEl.scrollHeight - top;
  const nodes = [];

  if (feed?.error) {
    nodes.push(
      h(
        'div.empty',
        h('h2', 'This could not be loaded'),
        h('p', feed.error),
        h('button.btn', { type: 'button', onclick: () => emit('reopen') }, 'Try again'),
      ),
    );
  } else if (!feed?.loaded) {
    nodes.push(h('div.empty', h('p', 'Loading…')));
  } else {
    const jobs = state.outgoing.filter((job) => job.channel === key);
    const info = channelInfo(key);
    if (info?.type === 'request') nodes.push(requestCard(info.request));
    if (feed.hasMore) {
      nodes.push(
        h('div.feed-more', h('button.btn.small', { type: 'button', onclick: () => emit('load-older') }, 'Show earlier items')),
      );
    }
    if (feed.items.length === 0 && jobs.length === 0) nodes.push(emptyState(key));
    let previous = null;
    for (const item of feed.items) {
      if (previous === null || !sameDay(previous, item.createdAt)) {
        nodes.push(h('div.day', formatDay(item.createdAt)));
      }
      nodes.push(elementFor(item));
      previous = item.createdAt;
    }
    for (const job of jobs) nodes.push(jobElement(job));
  }

  inner.replaceChildren(...nodes);

  if (mode === 'top') {
    feedEl.scrollTop = 0;
    measurePinned();
  } else if (mode === 'bottom' || (mode === 'keep' && wasPinned)) scrollToBottom();
  else if (mode === 'prepend') feedEl.scrollTop = feedEl.scrollHeight - fromBottom;
  else feedEl.scrollTop = top;

  for (const id of jobEls.keys()) {
    if (!state.outgoing.some((job) => job.id === id)) jobEls.delete(id);
  }
}

export function forgetItemElement(id) {
  itemEls.delete(id);
}

/** Shows the "new items" button when something arrived while scrolled up. */
export function offerJump(count) {
  jumpBtn.textContent = count > 1 ? `${count} new items ↓` : 'New item ↓';
  jumpBtn.hidden = false;
}

/** Keeps "expires in…" labels current. */
export function refreshTimes() {
  const feed = state.feeds.get(state.current);
  if (!feed?.loaded) return;
  for (const item of feed.items) {
    const label = itemEls.get(item.id)?.querySelector('.item-expiry');
    if (label) label.textContent = expiryText(item.expiresAt);
  }
}

feedEl.addEventListener(
  'scroll',
  () => {
    if (measurePinned()) {
      jumpBtn.hidden = true;
      emit('seen');
    }
  },
  { passive: true },
);

jumpBtn.addEventListener('click', () => {
  scrollToBottom();
  emit('seen');
});
