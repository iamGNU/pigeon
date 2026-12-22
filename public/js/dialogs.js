import { h, copyText, formatBytes, prefs } from './util.js';
import { icon } from './icons.js';
import { state, emit } from './state.js';
import { api } from './api.js';
import { toast } from './toast.js';
import { isPhone, inDesktopApp, desktopVersion } from './apps.js';

/**
 * Opens a modal dialog and returns { dialog, close }. Esc and a click outside close it.
 */
export function openDialog({ title, body, footer, className = '', onClose }) {
  const close = () => dialog.close();
  const dialog = h(
    `dialog${className ? `.${className}` : ''}`,
    { 'aria-label': title },
    h(
      'div.dlg-head',
      h('h2', title),
      h('button.icon-btn', { type: 'button', 'aria-label': 'Close', onclick: close }, icon('x')),
    ),
    h('div.dlg-body', body),
    footer ? h('div.dlg-foot', footer) : null,
  );
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) close(); // the backdrop counts as the dialog element itself
  });
  dialog.addEventListener('close', () => {
    dialog.remove();
    onClose?.();
  });
  document.body.append(dialog);
  dialog.showModal();
  return { dialog, close };
}

export const dialogOpen = () => Boolean(document.querySelector('dialog[open]'));

/** A dialog with a form. `onSubmit` may throw; its message is shown above the buttons. */
export function formDialog({ title, intro, fields, submitLabel, onSubmit }) {
  const error = h('div.form-error', { hidden: true, role: 'alert' });
  const submit = h('button.btn.primary', { type: 'submit' }, submitLabel);
  const form = h(
    'form',
    {
      onsubmit: async (event) => {
        event.preventDefault();
        error.hidden = true;
        submit.disabled = true;
        try {
          await onSubmit();
          handle.close();
        } catch (err) {
          error.textContent = err.message;
          error.hidden = false;
          submit.disabled = false;
        }
      },
    },
    intro ? h('p', intro) : null,
    fields,
    error,
    h(
      'div.dlg-foot',
      h('button.btn', { type: 'button', onclick: () => handle.close() }, 'Cancel'),
      submit,
    ),
  );
  const handle = openDialog({ title, body: form });
  form.querySelector('input')?.select();
  return handle;
}

export function confirmDialog({ title, message, confirmLabel, danger = false }) {
  return new Promise((resolve) => {
    let answer = false;
    const handle = openDialog({
      title,
      body: h('p', message),
      footer: [
        h('button.btn', { type: 'button', onclick: () => handle.close() }, 'Cancel'),
        h(
          `button.btn${danger ? '.danger' : '.primary'}`,
          {
            type: 'button',
            onclick: () => {
              answer = true;
              handle.close();
            },
          },
          confirmLabel,
        ),
      ],
      onClose: () => resolve(answer),
    });
  });
}

export function renameDialog() {
  const input = h('input.input', {
    type: 'text',
    value: state.me.name,
    maxLength: 32,
    required: true,
    autocomplete: 'off',
    enterKeyHint: 'done',
  });
  formDialog({
    title: 'Your name',
    intro: 'This is how colleagues find you when they want to send you something.',
    fields: h('label.field', h('span', 'Name'), input),
    submitLabel: 'Save',
    onSubmit: async () => {
      const { me } = await api('PATCH', '/api/me', { name: input.value });
      state.me = me;
      state.devices.set(me.id, me);
      emit('people');
    },
  });
}

/** A room name to start from, such as "Asha's room", that no visible room has yet. */
function suggestRoomName() {
  const taken = new Set([...state.rooms.values()].map((room) => room.name.trim().toLowerCase()));
  const base = `${state.me.name}'s room`;
  for (let n = 1; ; n += 1) {
    const candidate = n === 1 ? base : `${base} ${n}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

export function newRoomDialog() {
  const name = h('input.input', {
    type: 'text',
    value: suggestRoomName(), // selected when the dialog opens, so typing replaces it
    maxLength: 40,
    required: true,
    autocomplete: 'off',
    placeholder: 'For example: Design',
  });
  const pin = h('input.input', {
    type: 'text',
    maxLength: 32,
    minLength: 4,
    autocomplete: 'off',
    inputMode: 'numeric',
    placeholder: 'Leave empty for an open room',
  });
  formDialog({
    title: 'New team room',
    fields: [
      h('label.field', h('span', 'Room name'), name),
      h(
        'label.field',
        h('span', 'PIN (optional)'),
        pin,
        h('small', 'With a PIN, only people who enter it once on their device can see the room. Use at least 4 characters.'),
      ),
    ],
    submitLabel: 'Create room',
    onSubmit: async () => {
      const { room } = await api('POST', '/api/rooms', {
        name: name.value,
        pin: pin.value.trim() || undefined,
      });
      state.rooms.set(room.id, room);
      emit('rooms');
      emit('navigate', `room:${room.id}`);
    },
  });
}

/** The address a phone should open: this page's own, unless this is the host machine itself. */
export function shareAddress() {
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  if (!local) return location.origin;
  return state.app.lanUrls[0] ?? null;
}

export function phoneDialog() {
  const address = shareAddress();
  if (!address) {
    openDialog({
      title: 'Open on a phone',
      body: h('p', 'This computer is not connected to a network, so other devices cannot reach it yet.'),
    });
    return;
  }
  openDialog({
    title: 'Open on a phone',
    body: h(
      'div.qr',
      h('img', { src: `/api/qr.svg?u=${encodeURIComponent(address)}`, alt: `QR code for ${address}`, width: 220, height: 220 }),
      h(
        'div.address',
        h('span', address),
        h(
          'button.icon-btn',
          {
            type: 'button',
            title: 'Copy the address',
            'aria-label': 'Copy the address',
            onclick: async () => {
              const ok = await copyText(address);
              toast({ title: ok ? 'Address copied' : 'Could not copy. Select the address by hand.', kind: ok ? 'info' : 'error', timeout: 2500 });
            },
          },
          icon('copy'),
        ),
      ),
      h('p', 'Scan the code with the phone camera, or type the address into any browser. The device must be on the same network.'),
    ),
  });
}

function segmented(options, current, onPick) {
  const el = h('div.seg', { role: 'group' });
  const render = (value) => {
    el.replaceChildren(
      ...options.map(([key, label]) =>
        h(
          'button',
          {
            type: 'button',
            'aria-pressed': String(key === value),
            onclick: () => {
              onPick(key);
              render(key);
            },
          },
          label,
        ),
      ),
    );
  };
  render(current);
  return el;
}

export function settingsDialog() {
  const theme = segmented(
    [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']],
    prefs.get('theme', 'system'),
    (value) => {
      prefs.set('theme', value);
      if (value === 'system') delete document.documentElement.dataset.theme;
      else document.documentElement.dataset.theme = value;
    },
  );
  const sound = segmented(
    [['direct', 'Sent to me'], ['all', 'Everything'], ['off', 'Off']],
    prefs.get('sound', 'direct'),
    (value) => {
      prefs.set('sound', value);
      if (value !== 'off') emit('test-sound');
    },
  );

  const fields = [
    h('div.field', h('span', 'Appearance'), theme),
    h('div.field', h('span', 'Play a sound for'), sound),
  ];

  // Browsers only allow real desktop notifications on secure (https or localhost) pages.
  if (window.isSecureContext && 'Notification' in window) {
    const label = () =>
      Notification.permission === 'granted'
        ? 'Desktop notifications are on'
        : Notification.permission === 'denied'
          ? 'Blocked in the browser settings'
          : 'Turn on desktop notifications';
    const button = h(
      'button.btn',
      {
        type: 'button',
        disabled: Notification.permission !== 'default',
        onclick: async () => {
          await Notification.requestPermission();
          button.textContent = label();
          button.disabled = Notification.permission !== 'default';
        },
      },
      label(),
    );
    fields.push(h('div.field', h('span', 'When this tab is in the background'), button));
  }

  // The order tracker: approvers and admins sign in; anyone can link their devices.
  const go = (event) => () => {
    handle.close();
    emit(event);
  };
  fields.push(
    h(
      'div.field',
      h('span', 'Orders'),
      h(
        'div.menu-list',
        state.staff
          ? [
              h('div.muted', `Signed in as ${state.staff.name} (${[state.staff.approver && 'approver', state.staff.admin && 'admin'].filter(Boolean).join(' and ')})`),
              h('button.btn', { type: 'button', onclick: go('staff-pin') }, 'Change my PIN'),
              h('button.btn', { type: 'button', onclick: go('staff-signout') }, 'Sign out as approver or admin'),
            ]
          : h('button.btn', { type: 'button', onclick: go('staff-signin') }, 'Sign in as approver or admin'),
        h('button.btn', { type: 'button', onclick: go('link-devices') }, 'My devices: link a phone or computer'),
        h('button.btn', { type: 'button', onclick: go('link-enter') }, 'Link to my other device (enter a code)'),
      ),
    ),
  );

  // Pigeon as an app: on the computer, or on the phone's home screen.
  const phone = isPhone();
  fields.push(
    h(
      'div.field',
      h('span', phone ? 'On this phone' : 'Desktop app'),
      inDesktopApp()
        ? h('div.muted', `You are using the desktop app${desktopVersion() ? `, version ${desktopVersion()}` : ''}. Its address and start-on-login are in its tray icon’s menu.`)
        : phone
          ? h('div.menu-list', h('button.btn', { type: 'button', onclick: go('home-screen') }, 'Add Pigeon to the home screen'))
          : h(
              'div.menu-list',
              h('button.btn', { type: 'button', onclick: go('desktop-app') }, 'Get the desktop app'),
              h('div.muted', 'Notifications on your computer, even with the window closed.'),
            ),
    ),
  );

  fields.push(
    h(
      'div.about',
      `${state.app.name} ${state.app.version} · files up to ${formatBytes(state.app.maxFileSize)} each`,
    ),
  );
  const handle = openDialog({ title: 'Settings', body: fields, footer: [] });
}
