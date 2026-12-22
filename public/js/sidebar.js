import { $, h, setChildren, avatar, timeAgo, isPhoneKind } from './util.js';
import { icon } from './icons.js';
import { state, emit, unreadOf } from './state.js';
import { ordersBadge } from './orders-data.js';
import { renameDialog, newRoomDialog, phoneDialog, settingsDialog } from './dialogs.js';
import { homeScreenTip } from './apps.js';

const RECENT_MS = 30 * 24 * 3600 * 1000; // people unseen for longer are left out of the list
const FILTER_FROM = 9; // show the search box once the list is this long

const nav = $('nav');
const filter = h('input.people-filter', {
  type: 'search',
  placeholder: 'Find a person',
  'aria-label': 'Find a person',
  oninput: () => renderSidebar(),
});

function badge(key) {
  const count = unreadOf(key);
  return count ? h('span.badge', { 'aria-label': `${count} unread` }, count > 99 ? '99+' : String(count)) : null;
}

function navItem({ key, lead, label, sub, trailing }) {
  const active = key === state.current;
  return h(
    `button.nav-item${active ? '.active' : ''}${unreadOf(key) ? '.unread' : ''}`,
    { type: 'button', 'aria-current': active ? 'page' : null, onclick: () => emit('navigate', key) },
    lead,
    h('span.nav-text', h('div.nav-label', label), sub ? h('div.nav-sub', sub) : null),
    trailing,
    badge(key),
  );
}

/** The way into the order tracker, with a count of what is waiting. */
function ordersItem() {
  const key = state.current;
  const active = key === 'orders' || key.startsWith('orders/') || key.startsWith('req:');
  const count = ordersBadge();
  return h(
    `button.nav-item${active ? '.active' : ''}${count ? '.unread' : ''}`,
    { type: 'button', 'aria-current': active ? 'page' : null, onclick: () => emit('navigate', 'orders') },
    h('span.nav-icon', icon('box')),
    h(
      'span.nav-text',
      h('div.nav-label', 'Orders'),
      h('div.nav-sub', state.staff ? `Signed in as ${state.staff.name}` : 'Ask for parts and supplies'),
    ),
    count ? h('span.badge', { 'aria-label': `${count} need attention` }, count > 99 ? '99+' : String(count)) : null,
  );
}

function people() {
  const now = Date.now();
  const list = [...state.devices.values()].filter(
    (d) =>
      d.id !== state.me.id &&
      (d.online || now - d.lastSeen < RECENT_MS || state.channels.has(`dm:${d.id}`)),
  );
  const lastAt = (d) => state.channels.get(`dm:${d.id}`)?.lastAt ?? 0;
  return list.sort(
    (a, b) =>
      Math.sign(unreadOf(`dm:${b.id}`) - unreadOf(`dm:${a.id}`)) ||
      Number(b.online) - Number(a.online) ||
      lastAt(b) - lastAt(a) ||
      a.name.localeCompare(b.name),
  );
}

export function renderSidebar() {
  $('btn-me').replaceChildren(
    avatar(state.me, { large: true }),
    h('span.me-text', h('div.me-name', state.me.name), h('div.me-hint', 'You · click to rename')),
    icon('pencil'),
  );

  const rooms = [...state.rooms.values()].sort((a, b) => a.name.localeCompare(b.name));
  const everyone = people();
  const query = filter.value.trim().toLowerCase();
  const shown = query ? everyone.filter((d) => d.name.toLowerCase().includes(query)) : everyone;
  const online = everyone.filter((d) => d.online).length;
  const hadFocus = document.activeElement === filter;

  setChildren(
    nav,
    homeScreenTip(renderSidebar),
    navItem({ key: 'office', lead: h('span.nav-icon', icon('board')), label: 'Office board', sub: 'Everyone sees this' }),
    ordersItem(),

    h(
      'div.nav-title',
      h('span', 'Team rooms'),
      h('span.spacer'),
      h('button.icon-btn', { type: 'button', title: 'New team room', 'aria-label': 'New team room', onclick: newRoomDialog }, icon('plus')),
    ),
    rooms.length
      ? rooms.map((room) =>
          navItem({
            key: `room:${room.id}`,
            lead: h('span.nav-icon', icon(room.locked && !room.joined ? 'lock' : 'hash')),
            label: room.name,
            sub: room.locked ? (room.joined ? 'PIN room' : 'Locked. Needs a PIN') : null,
            trailing: room.locked && room.joined ? h('span.nav-lock', { title: 'Locked with a PIN' }, icon('lock')) : null,
          }),
        )
      : h('div.nav-empty', 'No rooms yet. Create one for your team with the + button.'),

    h(
      'div.nav-title',
      h('span', 'People'),
      everyone.length ? h('span.count', `· ${online} online`) : null,
    ),
    everyone.length >= FILTER_FROM || query ? filter : null,
    shown.length
      ? shown.map((person) =>
          navItem({
            key: `dm:${person.id}`,
            lead: avatar(person, { dot: true }),
            label: person.name,
            sub: person.online ? person.kind : `${person.kind} · ${timeAgo(person.lastSeen)}`,
            trailing: isPhoneKind(person.kind) ? h('span.nav-lock', { title: person.kind }, icon('phone')) : null,
          }),
        )
      : everyone.length
        ? h('div.nav-empty', 'Nobody matches that name.')
        : h(
            'div.nav-empty',
            'Nobody else is here yet. Colleagues appear when they open Pigeon.',
            h('div', h('button.btn.small', { type: 'button', onclick: phoneDialog }, icon('qr'), 'Show the address')),
          ),
  );
  if (hadFocus) filter.focus();
}

export function initSidebar() {
  $('brand-name').textContent = state.app.name;
  $('btn-phone').append(icon('qr'));
  $('btn-settings').append(icon('sliders'));
  $('btn-phone').addEventListener('click', phoneDialog);
  $('btn-settings').addEventListener('click', settingsDialog);
  $('btn-me').addEventListener('click', renameDialog);
  renderSidebar();
}
