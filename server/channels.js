export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** The stored name of the private channel between two devices. */
export function dmChannel(a, b) {
  return a < b ? `dm:${a}:${b}` : `dm:${b}:${a}`;
}

/**
 * Turns the channel key a browser uses ("office", "room:<id>", "dm:<other
 * device id>") into the stored channel name, checking that `me` may use it.
 */
export function resolveChannel(store, key, me) {
  if (key === 'office') return { channel: 'office', type: 'office' };

  if (typeof key === 'string' && key.startsWith('room:')) {
    const room = store.rooms.get(key.slice(5));
    if (!room) throw new HttpError(404, 'That room no longer exists.');
    if (!store.canAccessRoom(room, me.id)) throw new HttpError(403, 'Enter the room PIN first.');
    return { channel: `room:${room.id}`, type: 'room', room };
  }

  if (typeof key === 'string' && key.startsWith('dm:')) {
    const peerId = key.slice(3);
    if (peerId === me.id) throw new HttpError(400, 'You cannot send to yourself.');
    const peer = store.devices.get(peerId);
    if (!peer) throw new HttpError(404, 'That person is no longer on Pigeon.');
    return { channel: dmChannel(me.id, peer.id), type: 'dm', peer };
  }

  // Comment threads on purchase requests; the order tracker decides who may see them.
  if (typeof key === 'string' && key.startsWith('req:') && store.channelHooks) {
    return store.channelHooks.resolve(key, me);
  }

  throw new HttpError(400, 'Unknown destination.');
}

/** The key a given viewer's browser uses for a stored channel name. */
export function channelKeyFor(channel, viewerId) {
  if (!channel.startsWith('dm:')) return channel;
  const [, a, b] = channel.split(':');
  return `dm:${a === viewerId ? b : a}`;
}

export function canAccess(store, channel, deviceId) {
  if (channel === 'office') return true;
  if (channel.startsWith('room:')) {
    const room = store.rooms.get(channel.slice(5));
    return Boolean(room) && store.canAccessRoom(room, deviceId);
  }
  if (channel.startsWith('dm:')) {
    const [, a, b] = channel.split(':');
    return a === deviceId || b === deviceId;
  }
  if (channel.startsWith('req:')) return Boolean(store.channelHooks?.canAccess(channel, deviceId));
  return false;
}

/** Who should hear about changes in a channel: 'all' or a list of device ids. */
export function audience(store, channel) {
  if (channel.startsWith('dm:')) return channel.split(':').slice(1);
  if (channel.startsWith('req:')) return store.channelHooks?.audience(channel) ?? [];
  if (channel.startsWith('room:')) {
    const room = store.rooms.get(channel.slice(5));
    if (!room) return [];
    return room.pinHash ? [...room.members] : 'all';
  }
  return 'all';
}

/** Every channel this device can open that has something in it. */
export function channelsFor(store, device) {
  return [...store.byChannel.keys()].filter((channel) => canAccess(store, channel, device.id));
}
