// Approvers and admins (signing in with a personal PIN, and the team list
// admins manage), and linking several devices into one requester.
import { h, isCoarse } from './util.js';
import { icon } from './icons.js';
import { state, emit } from './state.js';
import { api } from './api.js';
import { toast, toastError } from './toast.js';
import { openDialog, formDialog, confirmDialog, shareAddress } from './dialogs.js';
import { applyOrders } from './orders-data.js';

const PIN_MIN = 6;

function pinInput(placeholder = 'PIN') {
  return h('input.input', {
    type: 'password',
    inputMode: 'numeric',
    autocomplete: 'off',
    required: true,
    minLength: PIN_MIN,
    maxLength: 32,
    placeholder,
  });
}

function rolesText(member) {
  return [member.approver && 'Approver', member.admin && 'Admin'].filter(Boolean).join(' and ');
}

// ---------------------------------------------------------------- sign in

export function signInDialog() {
  if (state.roster.length === 0) {
    openDialog({
      title: 'Sign in as approver or admin',
      body: [
        h('p', 'Nobody has been made an approver or admin yet.'),
        h('p', 'Whoever runs the server adds the first admin by typing this on that computer:'),
        h('div.address', h('span', 'npm run admin -- add-staff "Your name" admin')),
      ],
    });
    return;
  }
  const who = h(
    'select.input',
    { required: true },
    h('option', { value: '' }, 'Choose your name'),
    state.roster.map((m) => h('option', { value: m.id }, `${m.name} · ${rolesText(m)}`)),
  );
  const pin = pinInput('Your PIN');
  formDialog({
    title: 'Sign in as approver or admin',
    intro: 'Only for people who approve requests or place orders. You sign in once on each device.',
    fields: [h('label.field', h('span', 'Name'), who), h('label.field', h('span', 'PIN'), pin)],
    submitLabel: 'Sign in',
    onSubmit: async () => {
      if (!who.value) throw new Error('Choose your name.');
      const data = await api('POST', '/api/staff/signin', { staffId: who.value, pin: pin.value });
      applyOrders(data);
      emit('orders-changed');
      toast({ title: `Signed in as ${data.staff.name}`, body: rolesText(data.staff), timeout: 4000 });
    },
  });
  if (!isCoarse()) who.focus();
}

export async function signOut() {
  try {
    applyOrders(await api('POST', '/api/staff/signout'));
    emit('orders-changed');
    toast({ title: 'Signed out', body: 'This device is a requester again.', timeout: 3000 });
  } catch (err) {
    toastError(err);
  }
}

export function changePinDialog() {
  const current = pinInput('Current PIN');
  const next = pinInput('New PIN, at least 6 characters');
  const again = pinInput('New PIN again');
  formDialog({
    title: 'Change my PIN',
    intro: 'Your other devices will need the new PIN to sign in again.',
    fields: [
      h('label.field', h('span', 'Current PIN'), current),
      h('label.field', h('span', 'New PIN'), next),
      h('label.field', h('span', 'New PIN again'), again),
    ],
    submitLabel: 'Change PIN',
    onSubmit: async () => {
      if (next.value !== again.value) throw new Error('The two new PINs are not the same.');
      await api('POST', '/api/staff/me/pin', { current: current.value, pin: next.value });
      toast({ title: 'PIN changed', timeout: 3000 });
    },
  });
}

// ---------------------------------------------------------- team (admins)

function roleBoxes(member = { approver: true, admin: false }) {
  const approver = h('input', { type: 'checkbox', checked: member.approver });
  const admin = h('input', { type: 'checkbox', checked: member.admin });
  const el = h(
    'div.field',
    h('span', 'Roles'),
    h('label.check', approver, h('span', h('b', 'Approver'), h('small', 'Approves or rejects requests sent to them'))),
    h('label.check', admin, h('span', h('b', 'Admin'), h('small', 'Orders approved requests, updates them, manages this list'))),
  );
  return { el, approver, admin };
}

export function addStaffDialog() {
  const name = h('input.input', { type: 'text', required: true, maxLength: 60, autocomplete: 'off', placeholder: 'Their name' });
  const roles = roleBoxes();
  const pin = pinInput('At least 6 characters');
  formDialog({
    title: 'Add an approver or admin',
    intro: 'Choose a PIN and give it to them in person. They can change it after signing in.',
    fields: [h('label.field', h('span', 'Name'), name), roles.el, h('label.field', h('span', 'PIN'), pin)],
    submitLabel: 'Add',
    onSubmit: async () => {
      await api('POST', '/api/staff', {
        name: name.value,
        approver: roles.approver.checked,
        admin: roles.admin.checked,
        pin: pin.value,
      });
      toast({ title: `${name.value.trim()} was added`, timeout: 3000 });
    },
  });
}

export function editStaffDialog(member) {
  const name = h('input.input', { type: 'text', required: true, maxLength: 60, value: member.name, autocomplete: 'off' });
  const roles = roleBoxes(member);
  formDialog({
    title: `Change ${member.name}`,
    fields: [h('label.field', h('span', 'Name'), name), roles.el],
    submitLabel: 'Save',
    onSubmit: async () => {
      await api('PATCH', `/api/staff/${member.id}`, {
        name: name.value,
        approver: roles.approver.checked,
        admin: roles.admin.checked,
      });
    },
  });
}

export function resetPinDialog(member) {
  const pin = pinInput('At least 6 characters');
  formDialog({
    title: `New PIN for ${member.name}`,
    intro: 'They are signed out on every device until they sign in with the new PIN.',
    fields: h('label.field', h('span', 'New PIN'), pin),
    submitLabel: 'Set PIN',
    onSubmit: async () => {
      await api('POST', `/api/staff/${member.id}/pin`, { pin: pin.value });
      toast({ title: `New PIN set for ${member.name}`, timeout: 3000 });
    },
  });
}

export async function removeStaff(member) {
  const sure = await confirmDialog({
    title: `Remove ${member.name}?`,
    message: 'They will no longer be able to approve or order. Their past actions stay in the log.',
    confirmLabel: 'Remove',
    danger: true,
  });
  if (!sure) return;
  try {
    await api('DELETE', `/api/staff/${member.id}`);
  } catch (err) {
    toastError(err);
  }
}

// --------------------------------------------------------- linking devices

/** Shows a code that another phone or computer can scan or type to become the same requester. */
export async function linkDeviceDialog() {
  let data;
  try {
    data = await api('POST', '/api/link/start');
  } catch (err) {
    toastError(err);
    return;
  }
  const base = shareAddress() ?? location.origin;
  const url = `${base}/#link=${data.token}`;
  const left = h('small');
  const tick = () => {
    const seconds = Math.max(0, Math.round((data.expiresAt - Date.now()) / 1000));
    left.textContent = seconds
      ? `This code works once, for the next ${Math.ceil(seconds / 60)} min.`
      : 'This code has expired. Close this and make a new one.';
  };
  tick();
  const timer = setInterval(tick, 5000);
  openDialog({
    title: 'Link another device',
    body: h(
      'div.qr',
      h('p', 'Scan this with the phone camera on your other device, or open Pigeon there and type the code under Settings, Link to my other device.'),
      h('img', { src: `/api/qr.svg?u=${encodeURIComponent(url)}`, alt: 'QR code to link a device', width: 220, height: 220 }),
      h('div.link-code', data.code.replace(/(\d{3})(\d{3})/, '$1 $2')),
      left,
      h('p', 'Both devices then show the same requests and the same name.'),
    ),
    onClose: () => clearInterval(timer),
  });
}

async function claim(body) {
  const data = await api('POST', '/api/link/claim', body);
  // This device now goes by the other device's name.
  state.me = data.me;
  state.devices.set(data.me.id, data.me);
  applyOrders(data);
  emit('orders-changed');
  emit('people');
  toast({ title: 'This device is linked', body: 'Your requests from the other device are here now.', timeout: 5000 });
}

/** Called when the page was opened from a link QR code. */
export async function claimLinkToken(token) {
  try {
    await claim({ token });
  } catch (err) {
    toastError(err);
  }
}

export function enterLinkCodeDialog() {
  const code = h('input.input', {
    type: 'text',
    inputMode: 'numeric',
    autocomplete: 'one-time-code',
    required: true,
    maxLength: 7,
    placeholder: '123 456',
  });
  formDialog({
    title: 'Link to my other device',
    intro: 'On the device you already use, choose Link another device. Type the 6-digit code it shows.',
    fields: h('label.field', h('span', 'Code'), code),
    submitLabel: 'Link',
    onSubmit: () => claim({ code: code.value }),
  });
}

export async function linkedDevicesDialog() {
  let devices;
  try {
    ({ devices } = await api('GET', '/api/me/devices'));
  } catch (err) {
    toastError(err);
    return;
  }
  const list = h(
    'div.device-list',
    devices.map((device) =>
      h(
        'div.device-row',
        h('span.nav-icon', icon(device.kind === 'iPhone' || device.kind === 'Android' ? 'phone' : 'monitor')),
        h('div.device-text', h('b', device.current ? `${device.kind} (this one)` : device.kind), h('small', device.online ? 'Online now' : 'Not open right now')),
        devices.length > 1
          ? h(
              'button.btn.small',
              {
                type: 'button',
                onclick: async () => {
                  const sure = await confirmDialog({
                    title: device.current ? 'Unlink this device?' : `Unlink the ${device.kind}?`,
                    message: 'It will no longer show your requests. Your requests stay with your other devices.',
                    confirmLabel: 'Unlink',
                  });
                  if (!sure) return;
                  try {
                    await api('DELETE', `/api/me/devices/${device.id}`);
                    handle.close();
                  } catch (err) {
                    toastError(err);
                  }
                },
              },
              'Unlink',
            )
          : null,
      ),
    ),
  );
  const handle = openDialog({
    title: 'My devices',
    body: [
      h('p', devices.length > 1 ? 'These devices show the same requests.' : 'Only this device is linked to you.'),
      list,
    ],
    footer: [
      h('button.btn', { type: 'button', onclick: () => { handle.close(); enterLinkCodeDialog(); } }, 'Enter a code'),
      h('button.btn.primary', { type: 'button', onclick: () => { handle.close(); linkDeviceDialog(); } }, icon('link'), 'Link another device'),
    ],
  });
}
