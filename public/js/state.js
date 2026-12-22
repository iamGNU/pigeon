/** Everything the page knows. Modules change it and then emit an event. */
export const state = {
  app: null, // { name, version, maxFileSize, maxFilesPerShare, expiryOptions, lanUrls }
  me: null, // this device
  devices: new Map(), // id -> { id, name, color, kind, online, lastSeen }
  rooms: new Map(), // id -> { id, name, locked, joined, mine, createdAt }
  channels: new Map(), // key -> { unread, lastSeq, lastAt }
  feeds: new Map(), // key -> { items: [], hasMore, loaded }
  current: 'orders', // "orders/…", "req:<request id>", "office", "room:<id>" or "dm:<device id>"
  lastChat: 'office', // the board, room or person last open, for the phone's Chat tab
  outgoing: [], // uploads in progress

  // The order tracker
  requests: new Map(), // id -> request: every open one this device may see, plus any opened
  ordersList: null, // "mine", "approve" or "buy": the list of requests last looked at
  staff: null, // { id, name, approver, admin } while signed in as an approver or admin
  roster: [], // everyone who is an approver or admin
  person: null, // { id, devices }: devices linked together count as one requester
};

const handlers = new Map();

export function on(name, handler) {
  if (!handlers.has(name)) handlers.set(name, new Set());
  handlers.get(name).add(handler);
}

export function emit(name, detail) {
  for (const handler of handlers.get(name) ?? []) {
    try {
      handler(detail);
    } catch (err) {
      console.error(`Handler for "${name}" failed`, err);
    }
  }
}

/** What a channel key refers to, or null if it no longer exists. */
export function channelInfo(key) {
  if (key === 'office') return { type: 'office', title: 'Office board' };
  if (key?.startsWith('room:')) {
    const room = state.rooms.get(key.slice(5));
    return room ? { type: 'room', title: room.name, room } : null;
  }
  if (key?.startsWith('dm:')) {
    const person = state.devices.get(key.slice(3));
    return person && person.id !== state.me.id ? { type: 'dm', title: person.name, person } : null;
  }
  if (key?.startsWith('req:')) {
    const request = state.requests.get(key.slice(4));
    return request ? { type: 'request', title: `#${request.number} ${request.title}`, request } : null;
  }
  return null;
}

export function personName(id, fallback = 'Someone') {
  return state.devices.get(id)?.name ?? fallback;
}

export function totalUnread() {
  let total = 0;
  for (const [key, channel] of state.channels) {
    if (channelInfo(key)) total += channel.unread;
  }
  return total;
}

export function unreadOf(key) {
  return state.channels.get(key)?.unread ?? 0;
}

/** Forget everything cached about a channel (its room or person is gone). */
export function dropChannel(key) {
  state.channels.delete(key);
  state.feeds.delete(key);
}
