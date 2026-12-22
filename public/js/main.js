import { $, h, NARROW, WIDE } from './util.js';
import { state, on, emit, channelInfo, dropChannel } from './state.js';
import { api } from './api.js';
import { toast, toastError } from './toast.js';
import { connectLive } from './live.js';
import { initNotify, notifyItem, notifyRequest } from './notify.js';
import { initSidebar, renderSidebar } from './sidebar.js';
import { initComposer, updateComposer, hasDraft } from './composer.js';
import { sending } from './uploads.js';
import { renameDialog } from './dialogs.js';
import { desktopAppDialog, homeScreenDialog, homeScreenTip } from './apps.js';
import { applyOrders, upsertRequest, dropRequest } from './orders-data.js';
import { showOrders, refreshOrders, isOrdersRoute, resetOrdersCache, syncListPane } from './orders.js';
import { closeMenu } from './menu.js';
import { forgetSpending } from './spending.js';
import {
  claimLinkToken, signInDialog, signOut, changePinDialog, linkedDevicesDialog, enterLinkCodeDialog,
} from './staff.js';
import {
  renderFeed, renderHeader, renderLocked, updateJob, refreshTimes, isPinned, offerJump,
  forgetItemElement, forgetItemElements,
} from './feed.js';

const PAGE = 50;
const recentIds = new Set(); // items already handled, so nothing is announced twice
const goneIds = new Set(); // items removed while their channel was still loading
let missed = 0; // items that arrived while scrolled up
let bannerTimer = null;

// ------------------------------------------------------------------- state

/** Takes over the server's view of people, rooms and unread counts. */
function applySnapshot(data) {
  if (data.app) state.app = data.app;
  state.me = data.me;
  state.devices = new Map(data.devices.map((d) => [d.id, d]));
  state.rooms = new Map(data.rooms.map((r) => [r.id, r]));
  state.channels = new Map(Object.entries(data.channels));
  applyOrders(data.orders);
}

/** Is this channel on screen, in a window the person is using? */
const onScreen = (key) =>
  key === state.current && document.visibilityState === 'visible' && document.hasFocus();

/** What kind of screen is showing, for the styles (phones hide the tabs inside a request or form). */
function setView(view) {
  document.body.dataset.view = view;
}

/** Is the person looking at this channel's newest items right now? */
const watching = (key) => onScreen(key) && isPinned();

function markRead() {
  const key = state.current;
  const channel = state.channels.get(key);
  const feed = state.feeds.get(key);
  if (!channel?.unread || !feed?.loaded || !watching(key)) return;
  const seq = feed.items[feed.items.length - 1]?.seq;
  if (!seq) return;
  channel.unread = 0;
  missed = 0;
  renderSidebar();
  emit('unread');
  api('POST', '/api/read', { channel: key, seq }).catch(() => {});
}

// ----------------------------------------------------------------- loading

async function loadFeed(key) {
  let feed = state.feeds.get(key);
  if (feed?.loaded) return;
  feed = { items: [], hasMore: false, loaded: false, error: null, arrived: [] };
  state.feeds.set(key, feed);
  try {
    const data = await api('GET', `/api/items?channel=${encodeURIComponent(key)}&limit=${PAGE}`);
    if (state.feeds.get(key) !== feed) return; // replaced while loading
    // Add anything that arrived while the request was on its way.
    const byId = new Map([...data.items, ...feed.arrived].map((item) => [item.id, item]));
    feed.items = [...byId.values()].filter((item) => !goneIds.has(item.id)).sort((a, b) => a.seq - b.seq);
    feed.hasMore = data.hasMore;
    feed.loaded = true;
  } catch (err) {
    feed.error = err.message;
  }
}

async function loadOlder() {
  const key = state.current;
  const feed = state.feeds.get(key);
  if (!feed?.loaded || !feed.hasMore || feed.loadingOlder) return;
  feed.loadingOlder = true;
  try {
    const before = feed.items[0]?.seq ?? '';
    const data = await api('GET', `/api/items?channel=${encodeURIComponent(key)}&limit=${PAGE}&before=${before}`);
    const known = new Set(feed.items.map((item) => item.id));
    feed.items = [...data.items.filter((item) => !known.has(item.id)), ...feed.items];
    feed.hasMore = data.hasMore;
    if (state.current === key) renderFeed('prepend');
  } catch (err) {
    toastError(err);
  } finally {
    feed.loadingOlder = false;
  }
}

// -------------------------------------------------------------- navigation

/** Shows a chat place or a request. The address bar's #... part is the source of truth; see route(). */
async function openChannel(key) {
  if (!channelInfo(key)) key = 'office';
  state.current = key;
  missed = 0;
  const info = channelInfo(key);
  const locked = info.type === 'room' && !info.room.joined;
  if (info.type !== 'request') state.lastChat = key;
  setView(info.type === 'request' ? 'request' : 'chat');
  closeMenu();
  syncListPane(key);

  renderSidebar();
  renderHeader();
  updateComposer();
  $('orders').hidden = true;
  $('locked').hidden = !locked;
  $('feed').hidden = locked;
  $('composer').hidden = locked;
  $('btn-jump').hidden = true;
  if (locked) return renderLocked(info.room);

  // A request opens on its card at the top; other channels on the newest item.
  const start = info.type === 'request' ? 'top' : 'bottom';
  const feed = state.feeds.get(key);
  if (feed?.error) state.feeds.delete(key);
  renderFeed(start);
  if (!state.feeds.get(key)?.loaded) {
    await loadFeed(key);
    if (state.current !== key) return;
    renderFeed(start);
  }
  markRead();
}

/** Shows the Orders screen (lists, forms, team, log) in place of a feed. */
function openOrders(key) {
  state.current = key;
  missed = 0;
  const tab = key.split('/')[1] ?? '';
  setView(tab === 'new' || tab === 'edit' ? 'form' : 'orders');
  closeMenu();
  $('feed').hidden = true;
  $('locked').hidden = true;
  $('composer').hidden = true;
  $('btn-jump').hidden = true;
  $('orders').hidden = false;
  showOrders(key);
  renderSidebar(); // after showOrders: it marks the list that is open
}

/** A request that is not in memory (a finished one, or one opened from a link). */
async function fetchRequest(id) {
  try {
    const { request } = await api('GET', `/api/requests/${encodeURIComponent(id)}`);
    upsertRequest(request);
    return true;
  } catch {
    return false;
  }
}

async function route() {
  const key = decodeURIComponent(location.hash.slice(1));
  if (key.startsWith('link=')) {
    // Opened from the QR code of "Link another device".
    history.replaceState(null, '', `${location.pathname}#orders/mine`);
    await claimLinkToken(key.slice(5));
    return route();
  }
  if (isOrdersRoute(key)) return openOrders(key);
  if (key.startsWith('req:') && !channelInfo(key)) {
    const found = await fetchRequest(key.slice(4));
    if (decodeURIComponent(location.hash.slice(1)) !== key) return; // moved on while loading
    if (!found) {
      toast({ title: 'That request is not available to you.' });
      history.replaceState(null, '', `${location.pathname}#orders`);
      return route();
    }
  }
  if (!key) return openOrders('orders'); // Pigeon opens on the requests
  if (!channelInfo(key)) {
    history.replaceState(null, '', location.pathname);
    return route();
  }
  return openChannel(key);
}

function navigate(key) {
  if (decodeURIComponent(location.hash.slice(1)) === key) return route();
  location.hash = key; // triggers route()
}

// ------------------------------------------------------------------ events

function addItem(item, unread) {
  const key = item.channel;
  const isNew = !recentIds.has(item.id);
  recentIds.add(item.id);
  if (recentIds.size > 500) recentIds.delete(recentIds.values().next().value);

  const feed = state.feeds.get(key);
  if (feed?.loaded) {
    if (!feed.items.some((other) => other.id === item.id)) {
      feed.items.push(item);
      feed.items.sort((a, b) => a.seq - b.seq);
    }
  } else if (feed) {
    feed.arrived.push(item);
  }

  const channel = state.channels.get(key) ?? { unread: 0, lastSeq: 0, lastAt: 0 };
  state.channels.set(key, channel);
  channel.lastSeq = Math.max(channel.lastSeq, item.seq);
  channel.lastAt = Math.max(channel.lastAt, item.createdAt);
  const mine = item.sender === state.me.id;
  if (!mine && isNew) channel.unread = unread ?? channel.unread + 1;

  const seen = watching(key);
  if (key === state.current && feed?.loaded) {
    renderFeed(mine ? 'bottom' : 'keep');
    if (!mine && isNew && !isPinned()) offerJump(++missed);
  }
  if (seen) markRead();
  renderSidebar();
  emit('unread');
  if (isNew) notifyItem(item, { watching: seen });
}

function removeItem({ id, channel: key, unread }) {
  goneIds.add(id);
  if (goneIds.size > 500) goneIds.delete(goneIds.values().next().value);
  forgetItemElement(id);
  const feed = state.feeds.get(key);
  if (feed?.loaded) feed.items = feed.items.filter((item) => item.id !== id);
  const channel = state.channels.get(key);
  if (channel && unread !== undefined) channel.unread = unread;
  if (key === state.current) renderFeed('keep');
  renderSidebar();
  emit('unread');
}

function upsertDevice(device) {
  const old = state.devices.get(device.id);
  state.devices.set(device.id, device);
  if (device.id === state.me.id) state.me = { ...state.me, ...device };
  renderSidebar();
  if (state.current === `dm:${device.id}`) renderHeader();
  if (old && (old.name !== device.name || old.color !== device.color)) {
    forgetItemElements(); // items show the sender's name and colour
    renderFeed('keep');
  }
}

function leaveIfCurrent(key, message) {
  dropChannel(key);
  if (state.current === key) {
    toast({ title: message });
    history.replaceState(null, '', `${location.pathname}#office`); // stay in chat
    route();
  } else {
    renderSidebar();
  }
  emit('unread');
}

let hellos = 0;

/**
 * The first message on every live connection. From this point no change can be
 * missed, so anything cached from before is checked against it.
 */
function onHello(snapshot) {
  const first = hellos++ === 0;
  applySnapshot(snapshot);
  if (first) {
    // Moments after loading: keep the feeds that are already up to date.
    for (const [key, feed] of state.feeds) {
      const newest = feed.items[feed.items.length - 1]?.seq ?? 0;
      if (!feed.loaded || newest !== (state.channels.get(key)?.lastSeq ?? 0)) state.feeds.delete(key);
    }
  } else {
    // Back after a gap: items may have come and gone, and names may have changed.
    state.feeds.clear();
    forgetItemElements();
  }
  route();
  emit('unread');
}

function handleEvent(event) {
  switch (event.type) {
    case 'hello':
      return onHello(event);
    case 'item':
      return addItem(event.item, event.unread);
    case 'item-removed':
      return removeItem(event);
    case 'read': {
      const channel = state.channels.get(event.channel);
      if (channel) channel.unread = event.unread;
      renderSidebar();
      return emit('unread');
    }
    case 'device':
      return upsertDevice(event.device);
    case 'device-removed':
      state.devices.delete(event.id);
      return leaveIfCurrent(`dm:${event.id}`, 'That person is no longer on Pigeon.');
    case 'room': {
      const before = state.rooms.get(event.room.id);
      state.rooms.set(event.room.id, event.room);
      renderSidebar();
      if (state.current === `room:${event.room.id}` && before?.joined !== event.room.joined) route();
      return;
    }
    case 'request': {
      forgetSpending(); // a purchase may have changed
      const before = upsertRequest(event.request);
      // The card at the top shows the change, wherever the thread is scrolled.
      return notifyRequest(before, event.request, { watching: onScreen(`req:${event.request.id}`) });
    }
    case 'request-gone':
      return dropRequest(event.id);
    case 'orders':
      applyOrders(event);
      resetOrdersCache();
      return emit('requests');
    case 'roster':
      state.roster = event.roster;
      return refreshOrders();
    case 'room-removed': {
      const room = state.rooms.get(event.id);
      state.rooms.delete(event.id);
      return leaveIfCurrent(`room:${event.id}`, `The room ${room?.name ?? ''} was deleted.`.replace('  ', ' '));
    }
    default:
  }
}

/** Before reconnecting: check the server is back and still knows this device. */
async function beforeReconnect() {
  const data = await api('POST', '/api/bootstrap');
  state.app = data.app;
}

function setConnected(connected) {
  clearTimeout(bannerTimer);
  const banner = $('banner');
  if (connected) {
    banner.hidden = true;
    return;
  }
  // A short blip (a page that just woke up) is not worth a warning.
  bannerTimer = setTimeout(() => {
    banner.textContent = 'Connection lost. Trying to reconnect…';
    banner.hidden = false;
  }, 2500);
}

/** Something about requests changed: redraw whatever shows them. */
function refreshRequestViews() {
  renderSidebar();
  emit('unread');
  const key = state.current;
  if (isOrdersRoute(key)) {
    showOrders(key); // also leaves a tab the person may no longer use
  } else if (key.startsWith('req:')) {
    if (!channelInfo(key)) {
      toast({ title: 'You can no longer see that request.' });
      return navigate('orders');
    }
    syncListPane(key);
    renderHeader();
    updateComposer();
    renderFeed('keep');
  }
}

// ------------------------------------------------------------------- start

function wire() {
  on('navigate', navigate);
  on('reopen', route);
  on('load-older', loadOlder);
  on('seen', markRead);
  on('item', (item) => addItem(item));
  on('item-gone', removeItem);
  on('rooms', renderSidebar);
  on('rename', renameDialog);
  on('staff-signin', signInDialog);
  on('desktop-app', desktopAppDialog);
  on('home-screen', homeScreenDialog);
  on('staff-signout', signOut);
  on('staff-pin', changePinDialog);
  on('link-devices', linkedDevicesDialog);
  on('link-enter', enterLinkCodeDialog);
  on('requests', refreshRequestViews);
  on('orders-changed', () => {
    resetOrdersCache();
    refreshRequestViews();
  });
  on('people', () => {
    forgetItemElements();
    renderSidebar();
    renderFeed('keep');
  });
  on('outgoing', (job) => {
    if (job.channel === state.current) renderFeed(job.status === 'sending' ? 'bottom' : 'keep');
  });
  on('outgoing-progress', updateJob);

  window.addEventListener('hashchange', route);
  window.addEventListener('focus', markRead);
  document.addEventListener('visibilitychange', markRead);
  // Phone, computer, or wide enough for the request list beside a request: redraw for the new size.
  for (const query of [NARROW, WIDE]) {
    window.matchMedia(query).addEventListener('change', () => {
      updateComposer();
      route();
    });
  }
  // On a phone the title shows a dot when other places have something new.
  on('unread', () => {
    if (!isOrdersRoute(state.current) && !state.current.startsWith('req:')) renderHeader();
  });
  window.addEventListener('beforeunload', (event) => {
    if (sending() || hasDraft()) {
      event.preventDefault();
      event.returnValue = '';
    }
  });

  setInterval(() => {
    refreshTimes();
    renderSidebar(); // keeps "last seen" up to date
  }, 30_000);
}

async function start() {
  const splash = $('splash');
  try {
    applySnapshot(await api('POST', '/api/bootstrap'));
  } catch (err) {
    $('splash-text').textContent = err.message;
    if (!splash.querySelector('button')) {
      splash.append(h('button.btn.primary', { type: 'button', onclick: () => location.reload() }, 'Try again'));
    }
    return;
  }
  document.title = state.app.name;
  document.querySelector('meta[name="apple-mobile-web-app-title"]')?.setAttribute('content', state.app.name);
  wire();
  initNotify();
  initSidebar();
  initComposer();
  const tip = homeScreenTip(() => $('tip-slot').replaceChildren());
  if (tip) $('tip-slot').append(tip);
  splash.remove();
  $('app').hidden = false;
  await route();
  connectLive({ onEvent: handleEvent, onStatus: setConnected, beforeReconnect });
}

start();
