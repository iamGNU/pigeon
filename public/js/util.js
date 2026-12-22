import { icon } from './icons.js';

/**
 * Builds a DOM element. Text always goes in as text, never as HTML, so
 * whatever people type or name their files cannot inject markup.
 *
 *   h('button.btn.primary', { onclick: save, title: 'Save' }, 'Save')
 */
export function h(spec, props, ...children) {
  const [tag, ...classes] = spec.split('.');
  const el = document.createElement(tag || 'div');
  if (classes.length) el.className = classes.join(' ');
  if (props && (typeof props !== 'object' || props instanceof Node || Array.isArray(props))) {
    children.unshift(props);
    props = null;
  }
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key === 'class') el.classList.add(...String(value).split(' ').filter(Boolean));
    else if (key in el && key !== 'list' && key !== 'form') el[key] = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) append(el, child);
    else el.append(child instanceof Node ? child : String(child));
  }
}

export const $ = (id) => document.getElementById(id);

/** Replaces an element's children. Unlike replaceChildren(), it accepts arrays and skips null. */
export function setChildren(el, ...children) {
  el.replaceChildren();
  append(el, children);
  return el;
}

export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1).replace(/\.0$/, '')} ${units[unit]}`;
}

export function plural(count, one, many = `${one}s`) {
  return `${count} ${count === 1 ? one : many}`;
}

const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const fullDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const dayName = new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
const dayNameYear = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'long', year: 'numeric' });

export const formatClock = (ms) => clock.format(ms);
export const formatFull = (ms) => fullDate.format(ms);

const startOfDay = (ms) => new Date(ms).setHours(0, 0, 0, 0);

/** "Today", "Yesterday" or a date, for the lines that separate days in a feed. */
export function formatDay(ms) {
  const days = Math.round((startOfDay(Date.now()) - startOfDay(ms)) / 86_400_000);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return days < 300 ? dayName.format(ms) : dayNameYear.format(ms);
}

export const sameDay = (a, b) => startOfDay(a) === startOfDay(b);

function span(ms) {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${Math.max(1, minutes)} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h`;
  return `${Math.round(hours / 24)} days`;
}

/** "just now", "5 min ago", "3 h ago", "4 days ago". */
export function timeAgo(ms) {
  const diff = Date.now() - ms;
  return diff < 60_000 ? 'just now' : `${span(diff)} ago`;
}

/** "erased in 23 h", or "kept until deleted" when there is no expiry. */
export function expiryText(expiresAt) {
  if (expiresAt === null) return 'kept until deleted';
  const left = expiresAt - Date.now();
  return left <= 0 ? 'being erased' : `erased in ${span(left)}`;
}

export function initials(name) {
  const words = String(name).trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? [words[0], words[words.length - 1]] : words;
  const first = (word) => String.fromCodePoint(word.codePointAt(0));
  return letters.map(first).join('').toUpperCase() || '?';
}

/** The round coloured badge with a person's initials. `dot` adds the online marker. */
export function avatar(person, { large = false, dot = false } = {}) {
  const el = h(`span.avatar${large ? '.large' : ''}`, { 'aria-hidden': 'true' }, initials(person.name));
  el.style.setProperty('--av', `var(--avatar-${person.color ?? 9})`);
  if (dot) el.append(h(`span.dot${person.online ? '.online' : ''}`));
  return el;
}

const PHONE_KINDS = new Set(['iPhone', 'iPad', 'Android']);
export const isPhoneKind = (kind) => PHONE_KINDS.has(kind);

const ARCHIVES = /\.(zip|rar|7z|tar|gz|tgz|bz2|xz|iso|dmg)$/i;

/** Which icon and colour class a file gets. */
export function fileKind(file) {
  if (file.preview) return file.preview;
  return ARCHIVES.test(file.name) ? 'archive' : 'file';
}

export function fileIcon(file) {
  const kind = fileKind(file);
  return h(`span.file-icon.kind-${kind}`, icon(kind));
}

const URL_PATTERN = /https?:\/\/[^\s<>"'`]+/g;

/** Returns text as DOM nodes with web addresses turned into links. */
export function linkify(text) {
  const out = [];
  let last = 0;
  for (const match of text.matchAll(URL_PATTERN)) {
    // Punctuation that ends a sentence is not part of the address.
    let url = match[0].replace(/[.,;:!?]+$/, '');
    if (url.endsWith(')') && !url.includes('(')) url = url.slice(0, -1);
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
    } catch {
      continue;
    }
    if (match.index > last) out.push(text.slice(last, match.index));
    out.push(h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, url));
    last = match.index + url.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** Copies text. Plain http pages cannot use the modern clipboard API, so there is a fallback. */
export async function copyText(text) {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      /* fall back below */
    }
  }
  const area = h('textarea', { value: text, readOnly: true });
  area.style.cssText = 'position:fixed;top:0;left:0;opacity:0;';
  // Inside an open dialog, anything outside it cannot take focus.
  (document.querySelector('dialog[open]') ?? document.body).append(area);
  area.select();
  area.setSelectionRange(0, text.length);
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  area.remove();
  return ok;
}

export const isCoarse = () => window.matchMedia('(pointer: coarse)').matches;
export const NARROW = '(max-width: 760px)';
export const WIDE = '(min-width: 1100px)';
/** Phones: one column, tabs at the bottom. */
export const isNarrow = () => window.matchMedia(NARROW).matches;
/** Room for the request list beside the open request. */
export const isWide = () => window.matchMedia(WIDE).matches;

export function fileUrl(file, { download = false } = {}) {
  return `/api/files/${file.id}/${encodeURIComponent(file.name)}${download ? '?dl=1' : ''}`;
}

/** Local settings that should survive a reload. Falls back to memory if storage is blocked. */
const memory = new Map();
export const prefs = {
  get(key, fallback = null) {
    try {
      return localStorage.getItem(`ls.${key}`) ?? fallback;
    } catch {
      return memory.get(key) ?? fallback;
    }
  },
  set(key, value) {
    memory.set(key, value);
    try {
      localStorage.setItem(`ls.${key}`, value);
    } catch {
      /* kept in memory only */
    }
  },
};
