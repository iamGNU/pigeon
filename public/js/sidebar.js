// The sidebar on computers (orders first, chat below them), the list of chat
// places on phones, the menu behind your name, and the phone's bottom tabs.
import { $, h, setChildren, avatar, timeAgo, isPhoneKind, prefs } from './util.js';
import { icon } from './icons.js';
import { state, emit, unreadOf, channelInfo } from './state.js';
import { ordersBadge, ORDER_LISTS, ADMIN_PAGES, currentList, listCount } from './orders-data.js';
import { renameDialog, newRoomDialog, phoneDialog, settingsDialog } from './dialogs.js';
import { isPhone, inDesktopApp, isStandalone } from './apps.js';
import { openMenu } from './menu.js';

const RECENT_MS = 30 * 24 * 3600 * 1000; // people unseen for longer are left out of the list
const FILTER_FROM = 9; // show the search box once the list is this long
const PEOPLE_SHOWN = 5; // the rest wait behind "Show all": chat comes second to orders
const SIDEBAR_PAGES = ADMIN_PAGES.filter((page) => page.key !== 'team'); // the team is under your name

let allPeople = prefs.get('people.all') === '1';

const nav = $('nav');
const filter = h('input.people-filter', {
  type: 'search',
  placeholder: 'Find a person',
  'aria-label': 'Find a person',
  oninput: () => renderSidebar(),
});

export const isOrdersKey = (key) => key === 'orders' || key?.startsWith('orders/') || key?.startsWith('req:');

function badge(count, label) {
  return count ? h('span.badge', { 'aria-label': label ?? `${count} unread` }, count > 99 ? '99+' : String(count)) : null;
}

function navItem({ key, lead, label, title, trailing, count, quiet = false, active = key === state.current }) {
  const unread = count ?? unreadOf(key);
  return h(
    `button.nav-item${quiet ? '.quiet' : ''}${active ? '.active' : ''}${unread ? '.unread' : ''}`,
    { type: 'button', title, 'aria-current': active ? 'page' : null, onclick: () => emit('navigate', key) },
    lead,
    h('span.nav-label', label),
    trailing,
    badge(unread),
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

const personTitle = (person) =>
  person.online ? `${person.kind} · online now` : `${person.kind} · last seen ${timeAgo(person.lastSeen)}`;

const sortedRooms = () => [...state.rooms.values()].sort((a, b) => a.name.localeCompare(b.name));

const roomIcon = (room) => h('span.nav-icon', icon(room.locked && !room.joined ? 'lock' : 'hash'));

function roomTrailing(room) {
  return room.locked && room.joined ? h('span.nav-lock', { title: 'Locked with a PIN' }, icon('lock')) : null;
}

/** "Approver · Admin", or the kind of device for everyone else. */
export function whoAmI() {
  const staff = state.staff;
  if (staff) return [staff.approver && 'Approver', staff.admin && 'Admin'].filter(Boolean).join(' · ');
  return state.me.kind ? `This ${isPhoneKind(state.me.kind) ? 'phone' : 'computer'}` : 'You';
}

/** The Orders entry that is open: a list (also while one of its requests or the form is open) or an admin page. */
function openOrdersPage() {
  const key = state.current;
  if (key.startsWith('req:')) return currentList();
  if (!isOrdersKey(key)) return null;
  const page = key.split('/')[1];
  return !page || page === 'new' || page === 'edit' ? currentList() : page;
}

function showAllPeople(all) {
  allPeople = all;
  prefs.set('people.all', all ? '1' : '0');
  if (!all) filter.value = '';
  renderSidebar();
}

export function renderSidebar() {
  setChildren(
    $('btn-me'),
    avatar(state.me, { large: true }),
    h('span.me-text', h('span.me-name', state.me.name), h('span.me-sub', whoAmI())),
    icon('chevron-up'),
  );
  $('btn-me').setAttribute('aria-label', `${state.me.name}: your name, devices and settings`);

  const rooms = sortedRooms();
  const everyone = people();
  const query = filter.value.trim().toLowerCase();
  const online = everyone.filter((d) => d.online).length;
  const hadFocus = document.activeElement === filter;
  const open = openOrdersPage();

  // Chat keeps to a few people: anyone with something unread, then whoever is online or recent.
  const expanded = allPeople || Boolean(query);
  const shown = query
    ? everyone.filter((d) => d.name.toLowerCase().includes(query))
    : expanded
      ? everyone
      : everyone.filter((d, index) => index < PEOPLE_SHOWN || unreadOf(`dm:${d.id}`) || state.current === `dm:${d.id}`);
  const more = everyone.length > PEOPLE_SHOWN && (expanded || shown.length < everyone.length);

  setChildren(
    nav,
    h('div.nav-title', h('span', 'Orders')),
    ORDER_LISTS.filter((list) => list.show()).map((list) =>
      navItem({
        key: `orders/${list.key}`,
        lead: h('span.nav-icon', icon(list.icon)),
        label: list.title,
        count: listCount(list.key),
        active: open === list.key,
      }),
    ),
    state.staff?.admin
      ? SIDEBAR_PAGES.map((page) =>
          navItem({
            key: `orders/${page.key}`,
            lead: h('span.nav-icon', icon(page.icon)),
            label: page.title,
            count: 0,
            active: open === page.key,
          }),
        )
      : null,

    h(
      'div.nav-title.chat-title',
      h('span', 'Chat', online ? h('span.nav-note', ` · ${online} online`) : null),
      h('button.icon-btn.small', { type: 'button', title: 'New room', 'aria-label': 'New room', onclick: newRoomDialog }, icon('plus')),
    ),
    navItem({ key: 'office', quiet: true, lead: h('span.nav-icon', icon('board')), label: 'Office board' }),
    rooms.map((room) =>
      navItem({
        key: `room:${room.id}`,
        quiet: true,
        lead: roomIcon(room),
        label: room.name,
        title: room.locked && !room.joined ? 'Locked. Needs a PIN' : null,
        trailing: roomTrailing(room),
      }),
    ),
    (allPeople && everyone.length >= FILTER_FROM) || query ? filter : null,
    shown.length
      ? shown.map((person) =>
          navItem({
            key: `dm:${person.id}`,
            quiet: true,
            lead: avatar(person, { dot: true }),
            label: person.name,
            title: personTitle(person),
          }),
        )
      : everyone.length
        ? h('p.nav-empty', 'Nobody matches that name.')
        : h(
            'p.nav-empty',
            'Nobody else is here yet. Colleagues appear when they open Pigeon. ',
            h('button.link-btn', { type: 'button', onclick: phoneDialog }, 'Show the address'),
          ),
    more
      ? h(
          'button.nav-more',
          { type: 'button', 'aria-expanded': String(expanded), onclick: () => showAllPeople(!expanded) },
          expanded ? 'Show fewer people' : `Show all ${everyone.length} people`,
        )
      : null,
  );
  if (hadFocus) filter.focus();
  renderTabbar();
}

// ---------------------------------------------------------------- phones

/** Unread items in the office board, rooms and people (requests count under Orders). */
function chatUnread() {
  let total = 0;
  for (const [key, channel] of state.channels) {
    if (!key.startsWith('req:') && channelInfo(key)) total += channel.unread;
  }
  return total;
}

export function renderTabbar() {
  const bar = $('tabbar');
  const inOrders = isOrdersKey(state.current);
  const tab = (label, ic, active, count, onclick, aria) =>
    h(
      `button.tab-btn${active ? '.active' : ''}`,
      { type: 'button', 'aria-current': active ? 'page' : null, 'aria-label': aria ?? null, onclick },
      h('span.tab-icon', ic, count ? h('span.badge', count > 99 ? '99+' : String(count)) : null),
      h('span.tab-label', label),
    );
  const chatCount = chatUnread();
  const ordersCount = ordersBadge();
  setChildren(
    bar,
    tab('Orders', icon('box'), inOrders, ordersCount, () => emit('navigate', 'orders'),
      ordersCount ? `Orders, ${ordersCount} need attention` : null),
    tab('Chat', icon('chat'), !inOrders, chatCount, () => emit('navigate', channelInfo(state.lastChat) ? state.lastChat : 'office'),
      chatCount ? `Chat, ${chatCount} unread` : null),
    tab('Me', avatar(state.me), false, 0, (event) => openMeMenu(event.currentTarget), `Me: ${state.me.name}`),
  );
}

/** On a phone, the list of chat places opens from the title of the board, room or person. */
export function openPlaces(anchor) {
  const everyone = people();
  const online = everyone.filter((d) => d.online).length;
  openMenu(
    anchor,
    [
      {
        label: 'Office board',
        lead: h('span.nav-icon', icon('board')),
        badge: unreadOf('office'),
        current: state.current === 'office',
        onSelect: () => emit('navigate', 'office'),
      },
      { group: 'Rooms', action: { label: 'New room', icon: 'plus', onSelect: newRoomDialog } },
      ...sortedRooms().map((room) => ({
        label: room.name,
        lead: roomIcon(room),
        hint: room.locked && !room.joined ? 'Needs a PIN' : null,
        badge: unreadOf(`room:${room.id}`),
        current: state.current === `room:${room.id}`,
        onSelect: () => emit('navigate', `room:${room.id}`),
      })),
      { group: everyone.length ? `People · ${online} online` : 'People' },
      ...everyone.map((person) => ({
        label: person.name,
        lead: avatar(person, { dot: true }),
        hint: person.online ? null : timeAgo(person.lastSeen),
        badge: unreadOf(`dm:${person.id}`),
        current: state.current === `dm:${person.id}`,
        onSelect: () => emit('navigate', `dm:${person.id}`),
      })),
      everyone.length ? null : { label: 'Show the address for other devices', icon: 'qr', onSelect: phoneDialog },
    ],
    { label: 'Chat' },
  );
}

/** Do any other places have something unread? Shown as a dot on the phone's title. */
export function othersUnread() {
  for (const [key, channel] of state.channels) {
    if (key !== state.current && !key.startsWith('req:') && channel.unread && channelInfo(key)) return true;
  }
  return false;
}

// ------------------------------------------------------------ me and settings

function appItem() {
  if (inDesktopApp()) return null;
  if (isPhone()) {
    return isStandalone() ? null : { label: 'Add to the home screen', icon: 'phone', onSelect: () => emit('home-screen') };
  }
  return { label: 'Get the desktop app', icon: 'monitor', onSelect: () => emit('desktop-app') };
}

/** Everything about you: name, devices, signing in, settings, and admin tools. */
export function openMeMenu(anchor) {
  const staff = state.staff;
  openMenu(
    anchor,
    [
      { label: 'Change my name', icon: 'pencil', onSelect: renameDialog },
      { label: 'Open on a phone', icon: 'qr', onSelect: phoneDialog },
      { label: 'My devices', icon: 'link', hint: state.person?.devices > 1 ? `${state.person.devices} linked` : null, onSelect: () => emit('link-devices') },
      '-',
      staff
        ? { label: 'Change my PIN', icon: 'key', onSelect: () => emit('staff-pin') }
        : { label: 'Sign in as approver or admin', icon: 'shield', onSelect: () => emit('staff-signin') },
      staff && { label: 'Sign out as approver or admin', icon: 'logout', onSelect: () => emit('staff-signout') },
      appItem(),
      { label: 'Settings', icon: 'sliders', onSelect: settingsDialog },
      staff?.admin && { group: 'Admin' },
      staff?.admin && { label: 'Approvers and admins', icon: 'users', onSelect: () => emit('navigate', 'orders/team') },
    ],
    {
      label: 'You and settings',
      head: [avatar(state.me, { large: true }), h('span.me-text', h('span.me-name', state.me.name), h('span.me-sub', whoAmI()))],
      align: 'start',
    },
  );
}

export function initSidebar() {
  $('brand-name').textContent = state.app.name;
  setChildren($('btn-new'), icon('plus'), h('span', 'New request'));
  $('btn-new').addEventListener('click', () => emit('navigate', 'orders/new'));
  $('btn-me').addEventListener('click', (event) => openMeMenu(event.currentTarget));
  renderSidebar();
}
