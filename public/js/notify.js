import { prefs, plural } from './util.js';
import { state, on, emit, channelInfo, personName, totalUnread, unreadOf } from './state.js';
import { toast } from './toast.js';
import { needsMe } from './orders-data.js';

/** Set by the Pigeon desktop app: system notifications and a count on its icon. */
const desktop = window.pigeonDesktop ?? null;

let audio = null;

/** Browsers only let a page make sound after the person has clicked or typed in it. */
function unlockAudio() {
  try {
    audio ??= new (window.AudioContext ?? window.webkitAudioContext)();
    if (audio.state === 'suspended') audio.resume();
  } catch {
    audio = null;
  }
}

function chime() {
  if (!audio || audio.state !== 'running') return;
  const start = audio.currentTime;
  [660, 880].forEach((frequency, index) => {
    const at = start + index * 0.13;
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    oscillator.type = 'sine';
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(0.16, at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.4);
    oscillator.connect(gain).connect(audio.destination);
    oscillator.start(at);
    oscillator.stop(at + 0.42);
  });
}

// --- unread count in the tab title and on the tab icon

let baseIcon = null;
let lastBadge = -1;
let lastDesktopBadge = -1;

function drawFavicon(count) {
  const link = document.getElementById('favicon');
  if (count === 0) {
    link.type = 'image/svg+xml';
    link.href = '/favicon.svg';
    return;
  }
  if (!baseIcon?.complete || !baseIcon.naturalWidth) return;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(baseIcon, 0, 0, 64, 64);
  ctx.beginPath();
  ctx.arc(46, 18, 16, 0, Math.PI * 2);
  ctx.fillStyle = '#e5484d';
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();
  link.type = 'image/png';
  link.href = canvas.toDataURL('image/png');
}

export function updateBadge() {
  const count = totalUnread();
  if (desktop) {
    // The app's icon also counts requests waiting for this person (unread comments are counted already).
    let waiting = 0;
    for (const request of state.requests.values()) {
      if (needsMe(request) && !unreadOf(`req:${request.id}`)) waiting++;
    }
    if (count + waiting !== lastDesktopBadge) {
      lastDesktopBadge = count + waiting;
      desktop.setBadge(lastDesktopBadge);
    }
  }
  if (count === lastBadge) return;
  lastBadge = count;
  document.title = count > 0 ? `(${count > 99 ? '99+' : count}) ${state.app.name}` : state.app.name;
  drawFavicon(count);
}

// --- a new item arrived

function describe(item) {
  const who = personName(item.sender, item.senderName);
  const info = channelInfo(item.channel);
  const what =
    item.files.length === 0 ? 'a note' : item.files.length === 1 ? 'a file' : plural(item.files.length, 'file');
  const onRequest = item.channel.startsWith('req:');
  const title = onRequest
    ? `${who} commented on ${info ? info.title : 'a request'}`
    : info?.type === 'dm'
      ? `${who} sent you ${what}`
      : info?.type === 'room'
        ? `${who} shared ${what} in ${info.title}`
        : `${who} shared ${what} on the Office board`;
  const names = item.files.slice(0, 3).map((f) => f.name).join(', ');
  const more = item.files.length > 3 ? ` and ${item.files.length - 3} more` : '';
  const body = [item.text, names + more].filter(Boolean).join(' · ').slice(0, 200);
  return { title, body, direct: info?.type === 'dm' || onRequest };
}

/** Tells the person about an item from someone else, unless they are looking right at it. */
export function notifyItem(item, { watching }) {
  if (item.sender === state.me.id || watching) return;
  const { title, body, direct } = describe(item);
  const open = () => {
    window.focus();
    emit('navigate', item.channel);
  };

  alert({ title, body, open, direct, system: true, tag: item.channel });
}

/** Shows a message, plays the chime and, when the page is hidden, a system notification. */
function alert({ title, body, open, direct, system, tag }) {
  toast({ title, body, onClick: open, timeout: direct ? 12_000 : 6000 });

  const sound = prefs.get('sound', 'direct');
  if (sound === 'all' || (sound === 'direct' && direct)) chime();

  // The desktop app shows it whenever its window is not the one in front.
  if (system && desktop) {
    if (document.visibilityState === 'hidden' || !document.hasFocus()) desktop.notify({ title, body, tag });
    return;
  }
  if (
    system &&
    document.visibilityState === 'hidden' &&
    window.isSecureContext &&
    'Notification' in window &&
    Notification.permission === 'granted'
  ) {
    try {
      const note = new Notification(title, { body, tag, icon: '/favicon.svg' });
      note.onclick = () => {
        open();
        note.close();
      };
    } catch {
      /* some phones only allow notifications from installed apps */
    }
  }
}

/**
 * Tells the person about a step someone else took on a request they can see.
 * Steps that need them, or that concern their own request, also ring.
 */
export function notifyRequest(before, request, { watching }) {
  const last = request.last;
  if (!last || last.mine || last.seq === before?.last?.seq || watching) return;
  const direct = needsMe(request) || request.roles.owner;
  const body = [`By ${last.by}`, last.note].filter(Boolean).join(': ').slice(0, 200);
  alert({
    title: last.text,
    body,
    direct,
    system: direct,
    tag: `req:${request.id}`,
    open: () => {
      window.focus();
      emit('navigate', `req:${request.id}`);
    },
  });
}

export function initNotify() {
  for (const type of ['pointerdown', 'keydown']) {
    window.addEventListener(type, unlockAudio, { capture: true, passive: true });
  }
  baseIcon = new Image();
  baseIcon.onload = () => {
    lastBadge = -1;
    updateBadge();
  };
  baseIcon.src = '/favicon.svg';
  on('unread', updateBadge);
  on('requests', updateBadge);
  // Clicking one of the app's notifications opens what it was about.
  desktop?.onNotificationClick((tag) => {
    if (tag) emit('navigate', tag);
  });
  on('test-sound', () => {
    unlockAudio();
    chime();
  });
  updateBadge();
}
