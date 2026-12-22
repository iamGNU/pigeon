import { $, h, formatBytes, plural, prefs, isCoarse, isNarrow } from './util.js';
import { icon } from './icons.js';
import { state, emit, channelInfo } from './state.js';
import { api } from './api.js';
import { toast, toastError } from './toast.js';
import { dialogOpen } from './dialogs.js';
import { startShare } from './uploads.js';
import { openMenu, choiceRow } from './menu.js';

const textEl = $('text');
const stagedEl = $('staged');
const sendBtn = $('btn-send');
const addBtn = $('btn-add');
const noteEl = $('composer-note');
const overlay = $('drop-overlay');

const EXPIRY_LABELS = { '1h': '1 hour', '1d': '1 day', '7d': '7 days', '30d': '30 days', forever: 'Until deleted' };
let expiry = '1d'; // how long what is shared now stays on the server
let folderOk = false;
const JUNK = /^(\.DS_Store|Thumbs\.db|desktop\.ini)$/i;
const THUMB_MAX_BYTES = 15 * 1024 * 1024;

let staged = []; // files waiting for Send: { file, path }
let thumbUrls = [];

/** Can something be shared into the channel that is open right now? */
function canShareHere() {
  const info = channelInfo(state.current);
  return Boolean(info) && !(info.type === 'room' && !info.room.joined) && !dialogOpen();
}

function destination() {
  const info = channelInfo(state.current);
  if (info?.type === 'dm') return `with ${info.title}`;
  if (info?.type === 'room') return `in ${info.title}`;
  if (info?.type === 'request') return `on request #${info.request.number}`;
  return 'on the Office board';
}

/** The line under the message box: how long things stay. */
function updateNote() {
  const info = channelInfo(state.current);
  if (info?.type === 'request') {
    noteEl.textContent = 'Comments and files stay with the request.';
  } else if (expiry === 'forever') {
    noteEl.textContent = 'Kept until someone deletes it.';
  } else {
    noteEl.textContent = `Kept for ${EXPIRY_LABELS[expiry] ?? expiry}, then erased. Change this with +.`;
  }
}

/** The send button shows only when there is something to send. */
function updateSend() {
  sendBtn.hidden = !textEl.value.trim() && staged.length === 0;
}

/** Call when the open channel changes. */
export function updateComposer() {
  const info = channelInfo(state.current);
  const request = info?.type === 'request';
  addBtn.setAttribute('aria-label', request ? 'Add a photo, a quote or the bill' : 'Add files or a folder, or choose how long to keep it');
  addBtn.title = request ? 'Add files' : 'Add files, or how long to keep it';
  updateNote();
  if (isNarrow()) {
    textEl.placeholder = request ? 'Comment' : info?.type === 'dm' ? `Message ${info.title}` : 'Write a note';
    return;
  }
  textEl.placeholder = request
    ? 'Comment, or drop a photo, a quote or the bill'
    : info?.type === 'dm'
      ? `Message ${info.title}, or drop files here`
      : `Write a note ${destination()}, or drop files here`;
}

function openAddMenu() {
  const request = channelInfo(state.current)?.type === 'request';
  const options = state.app.expiryOptions.map((key) => [key, EXPIRY_LABELS[key] ?? key]);
  openMenu(
    addBtn,
    [
      { label: request ? 'Photos or files' : 'Files or photos', icon: 'paperclip', onSelect: () => $('pick-files').click() },
      isCoarse() && { label: 'Take a photo', icon: 'camera', onSelect: () => $('pick-camera').click() },
      folderOk && !request && { label: 'A whole folder', icon: 'folder', onSelect: () => $('pick-folder').click() },
      !request && { group: 'Keep it for' },
      !request && {
        node: choiceRow(options, expiry, (key) => {
          expiry = key;
          prefs.set('expiry', key);
          updateNote();
        }, 'Keep it for'),
      },
    ],
    { label: 'Add', align: 'start' },
  );
}

function autosize() {
  textEl.style.height = 'auto';
  textEl.style.height = `${Math.min(textEl.scrollHeight, 180)}px`;
}

// ------------------------------------------------------------ staged files

function renderStaged() {
  for (const url of thumbUrls) URL.revokeObjectURL(url);
  thumbUrls = [];
  stagedEl.hidden = staged.length === 0;
  if (staged.length === 0) {
    updateSend();
    return stagedEl.replaceChildren();
  }

  // Files that came in a folder are shown as one chip for the folder.
  const folders = new Map();
  const chips = [];
  for (const entry of staged) {
    const slash = entry.path.indexOf('/');
    if (slash < 0) {
      chips.push(fileChip(entry));
      continue;
    }
    const top = entry.path.slice(0, slash);
    if (!folders.has(top)) {
      const group = [];
      folders.set(top, group);
      chips.push(() => folderChip(top, group));
    }
    folders.get(top).push(entry);
  }

  const total = staged.reduce((sum, entry) => sum + entry.file.size, 0);
  updateSend();
  stagedEl.replaceChildren(
    ...chips.map((chip) => (typeof chip === 'function' ? chip() : chip)),
    staged.length > 1
      ? h('div.staged-total', `${plural(staged.length, 'file')} · ${formatBytes(total)} · ready to send ${destination()}`)
      : h('div.staged-total', `Ready to send ${destination()}`),
  );
}

function removeButton(label, onRemove) {
  return h(
    'button.icon-btn',
    { type: 'button', 'aria-label': `Remove ${label}`, title: 'Remove', onclick: onRemove },
    icon('x'),
  );
}

function fileChip(entry) {
  const { file } = entry;
  let thumb = icon('file');
  if (file.type.startsWith('image/') && file.size <= THUMB_MAX_BYTES) {
    const url = URL.createObjectURL(file);
    thumbUrls.push(url);
    thumb = h('img', { src: url, alt: '' });
  }
  return h(
    'div.chip',
    h('span.chip-thumb', thumb),
    h('div.chip-text', h('div.chip-name', { title: file.name }, file.name), h('div.chip-size', formatBytes(file.size))),
    removeButton(file.name, () => {
      staged = staged.filter((other) => other !== entry);
      renderStaged();
    }),
  );
}

function folderChip(name, group) {
  const bytes = group.reduce((sum, entry) => sum + entry.file.size, 0);
  return h(
    'div.chip',
    h('span.chip-thumb', icon('folder')),
    h('div.chip-text', h('div.chip-name', { title: name }, name), h('div.chip-size', `${plural(group.length, 'file')} · ${formatBytes(bytes)}`)),
    removeButton(name, () => {
      staged = staged.filter((entry) => !group.includes(entry));
      renderStaged();
    }),
  );
}

/** Adds files to the waiting list, after checking them against the limits. */
export function stageFiles(entries) {
  const { maxFileSize, maxFilesPerShare } = state.app;
  const tooBig = [];
  const fresh = [];
  for (const entry of entries) {
    if (entry.file.size > maxFileSize) {
      tooBig.push(entry.file.name);
      continue;
    }
    const same = (other) =>
      other.path === entry.path &&
      other.file.size === entry.file.size &&
      other.file.lastModified === entry.file.lastModified;
    if (!staged.some(same) && !fresh.some(same)) fresh.push(entry);
  }
  if (tooBig.length) {
    toast({
      kind: 'error',
      title: tooBig.length === 1 ? `${tooBig[0]} is too large` : `${tooBig.length} files are too large`,
      body: `Each file can be at most ${formatBytes(maxFileSize)}.`,
      timeout: 8000,
    });
  }
  if (staged.length + fresh.length > maxFilesPerShare) {
    toast({
      kind: 'error',
      title: 'Too many files at once',
      body: `You can share up to ${maxFilesPerShare} files in one go. Zip the folder first, or send it in parts.`,
      timeout: 8000,
    });
    return;
  }
  if (fresh.length === 0) return;
  staged = [...staged, ...fresh];
  renderStaged();
  if (!isCoarse()) textEl.focus();
}

// -------------------------------------------------------------------- send

async function send() {
  if (!canShareHere()) return;
  const channel = state.current;
  const text = textEl.value.trim();
  const expiresIn = expiry;

  if (staged.length) {
    startShare({ channel, entries: staged, text, expiresIn });
    staged = [];
    textEl.value = '';
    renderStaged();
    autosize();
    updateSend();
    return;
  }
  if (!text) return textEl.focus();

  sendBtn.disabled = true;
  try {
    const { item } = await api('POST', '/api/items', { channel, text, expiresIn });
    textEl.value = '';
    autosize();
    updateSend();
    emit('item', item);
  } catch (err) {
    toastError(err);
  } finally {
    sendBtn.disabled = false;
    if (!isCoarse()) textEl.focus();
  }
}

// ------------------------------------------------------------ drag and drop

function readEntries(reader) {
  return new Promise((resolve) => reader.readEntries(resolve, () => resolve([])));
}

async function walk(entry, out, limit) {
  if (out.length > limit) return;
  if (entry.isFile) {
    const file = await new Promise((resolve) => entry.file(resolve, () => resolve(null)));
    if (file && !JUNK.test(file.name)) out.push({ file, path: entry.fullPath.replace(/^\/+/, '') });
  } else if (entry.isDirectory) {
    const reader = entry.createReader();
    // A folder is read in batches; an empty batch means the end.
    for (let batch = await readEntries(reader); batch.length; batch = await readEntries(reader)) {
      for (const child of batch) await walk(child, out, limit);
    }
  }
}

/** Reads what was dropped, going into folders. Must be called directly in the drop event. */
async function entriesFromDrop(dataTransfer) {
  const plain = [...dataTransfer.files];
  const roots = [...(dataTransfer.items ?? [])]
    .filter((item) => item.kind === 'file')
    .map((item) => (item.webkitGetAsEntry ? item.webkitGetAsEntry() : null));
  if (!roots.some((root) => root?.isDirectory)) {
    return plain.map((file) => ({ file, path: file.name }));
  }
  const out = [];
  for (const root of roots) {
    if (root) await walk(root, out, state.app.maxFilesPerShare);
  }
  return out;
}

function initDrop() {
  let depth = 0;
  const carriesFiles = (event) => [...(event.dataTransfer?.types ?? [])].includes('Files');
  const hide = () => {
    depth = 0;
    overlay.hidden = true;
  };

  window.addEventListener('dragenter', (event) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    depth++;
    if (canShareHere()) {
      $('drop-text').textContent = `Drop to share ${destination()}`;
      overlay.hidden = false;
    }
  });
  window.addEventListener('dragover', (event) => {
    if (!carriesFiles(event)) return;
    event.preventDefault(); // without this the browser would open the file instead
    event.dataTransfer.dropEffect = canShareHere() ? 'copy' : 'none';
  });
  window.addEventListener('dragleave', (event) => {
    if (!carriesFiles(event)) return;
    depth = Math.max(0, depth - 1);
    if (depth === 0) hide();
  });
  window.addEventListener('drop', async (event) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    hide();
    if (!canShareHere()) return;
    const entries = await entriesFromDrop(event.dataTransfer);
    if (entries.length === 0) {
      toast({ kind: 'error', title: 'Nothing to share', body: 'That folder is empty.' });
      return;
    }
    stageFiles(entries);
  });
}

// ------------------------------------------------------------------- paste

function pastedName(file) {
  // Browsers call every pasted picture "image.png"; give it a name people can tell apart.
  if (!/^image\.(png|jpe?g|gif|webp|bmp)$/i.test(file.name)) return file;
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}.${pad(now.getMinutes())}.${pad(now.getSeconds())}`;
  const ext = file.name.slice(file.name.lastIndexOf('.'));
  return new File([file], `Screenshot ${stamp}${ext}`, { type: file.type, lastModified: Date.now() });
}

function initPaste() {
  document.addEventListener('paste', (event) => {
    if (!canShareHere()) return;
    const files = [...(event.clipboardData?.files ?? [])];
    if (files.length) {
      event.preventDefault();
      stageFiles(files.map((file) => ({ file: pastedName(file), path: pastedName(file).name })));
      return;
    }
    // Text pasted while no text box is focused goes into the message box.
    const target = event.target;
    if (target instanceof HTMLElement && target.closest('input, textarea, [contenteditable]')) return;
    const text = event.clipboardData?.getData('text/plain');
    if (!text) return;
    event.preventDefault();
    textEl.focus();
    textEl.setRangeText(text, textEl.selectionStart, textEl.selectionEnd, 'end');
    autosize();
    updateSend();
  });
}

// -------------------------------------------------------------------- init

export function initComposer() {
  addBtn.append(icon('plus'));
  sendBtn.append(icon('arrow-up'));
  $('drop-icon').append(icon('upload'));
  addBtn.addEventListener('click', openAddMenu);

  const saved = prefs.get('expiry', '1d');
  const options = state.app.expiryOptions;
  expiry = options.includes(saved) ? saved : options.includes('1d') ? '1d' : options[0];

  const pickFiles = $('pick-files');
  const pickFolder = $('pick-folder');
  const pickCamera = $('pick-camera');
  for (const picker of [pickFiles, pickCamera]) {
    picker.addEventListener('change', () => {
      stageFiles([...picker.files].map((file) => ({ file, path: file.name })));
      picker.value = '';
    });
  }

  // Phones cannot pick a whole folder.
  folderOk = 'webkitdirectory' in HTMLInputElement.prototype && !isCoarse();
  pickFolder.addEventListener('change', () => {
    const entries = [...pickFolder.files]
      .filter((file) => !JUNK.test(file.name))
      .map((file) => ({ file, path: file.webkitRelativePath || file.name }));
    pickFolder.value = '';
    if (entries.length === 0) {
      toast({ kind: 'error', title: 'Nothing to share', body: 'That folder is empty.' });
      return;
    }
    stageFiles(entries);
  });

  sendBtn.addEventListener('click', send);
  textEl.addEventListener('input', () => {
    autosize();
    updateSend();
  });
  textEl.addEventListener('keydown', (event) => {
    // Enter sends on computers; on phones it makes a new line and the button sends.
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && !isCoarse()) {
      event.preventDefault();
      send();
    }
  });

  initDrop();
  initPaste();
  updateComposer();
}

export const hasDraft = () => staged.length > 0;
