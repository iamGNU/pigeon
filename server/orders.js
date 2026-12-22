// The order tracker: approvers and admins with personal PINs, devices linked
// into one person, purchase requests and their steps, and the change log.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { OrderBook } from './book.js';
import { AuditLog } from './auditlog.js';
import { HttpError } from './channels.js';
import { FailureLimiter } from './limiter.js';
import { createLinkPreviewer, IMAGE_TYPES } from './preview.js';
import {
  parseRange, spendingReport, isSpend, toCsv, REQUEST_COLUMNS, requestRow, LOG_COLUMNS, logRow,
} from './reports.js';
import {
  ACTIONS,
  CLOSED,
  FIELD_LABELS,
  STATUS_LABELS,
  availableActions,
  statusLabel,
  cleanRequestFields,
  cleanStepFields,
  cleanNote,
  cleanLine,
  diff,
} from './requests.js';

const PIN_MIN = 6;
const PIN_MAX = 32;
const LINK_CODE_MS = 10 * 60_000;
const REQUEST_FIELDS = [
  'kind', 'title', 'link', 'specs', 'shop', 'quantity', 'unit', 'department',
  'neededBy', 'urgent', 'reason', 'estPrice',
];
const PURCHASE_FIELDS = ['vendor', 'shop', 'orderNo', 'price', 'expectedDate', 'trackingUrl'];
const COMMENT_ACTIONS = new Set(['request.commented', 'request.comment-deleted']);
const SERVER_ACTOR = { name: 'Admin tool on the server', as: 'server', staffId: null, deviceId: null, deviceName: null };

const STEP_VERBS = {
  withdraw: 'Withdrew',
  approve: 'Approved',
  reject: 'Rejected',
  'ask-changes': 'Asked for changes to',
  order: 'Ordered',
  ship: 'Marked as shipped',
  arrive: 'Marked as arrived',
  handover: 'Handed over',
  confirm: 'Confirmed receiving',
  problem: 'Reported a problem with',
  reorder: 'Sent back for ordering again',
  hold: 'Put on hold',
  resume: 'Resumed',
  cancel: 'Cancelled',
  'edit-purchase': 'Changed the order details of',
};

function checkPin(pin) {
  const text = String(pin ?? '');
  if (text.length < PIN_MIN || text.length > PIN_MAX) {
    throw new HttpError(400, `A PIN must be ${PIN_MIN} to ${PIN_MAX} characters long.`);
  }
  return text;
}

const generatedPin = () => String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');

function rolesText(member) {
  const roles = [member.approver && 'approver', member.admin && 'admin'].filter(Boolean);
  return roles.join(' and ') || 'no role';
}

/**
 * Builds the order tracker on top of the sharing store and live hub.
 * Returns { book, log, mount, snapshotFor, sweep, flush, ... }.
 */
export function createOrders({ store, hub, dataDir, viewDevice, allowPrivateLinks = false }) {
  const previewer = createLinkPreviewer({ dir: path.join(dataDir, 'previews'), allowPrivate: allowPrivateLinks });
  const imagesDir = path.join(dataDir, 'request-images');
  fs.mkdirSync(imagesDir, { recursive: true });
  const previewLimit = new FailureLimiter(30, 10 * 60_000); // lookups per device, counted as "failures"
  const book = new OrderBook(dataDir);
  book.load();
  const log = new AuditLog(dataDir);
  log.load();
  if (log.problem) {
    console.error(`  Warning: the order log failed its check (${log.problem}). Run: npm run admin -- verify-log`);
  }

  const signinDeviceLimit = new FailureLimiter(5, 60_000);
  const signinStaffLimit = new FailureLimiter(20, 10 * 60_000);
  const linkDeviceLimit = new FailureLimiter(10, 10 * 60_000);
  const linkAllLimit = new FailureLimiter(60, 10 * 60_000);
  const linkCodes = new Map(); // code -> { code, token, personId, deviceId, expires }
  let lastBackupDay = null;

  // ------------------------------------------------------------- who is who

  /** The staff member a device is signed in as, if the sign-in is still valid. */
  function staffFor(device) {
    if (!device?.staffId) return null;
    const member = book.staff.get(device.staffId);
    if (!member || member.removedAt || device.staffPinVersion !== member.pinVersion) return null;
    return member;
  }

  const devicesOf = (personId) => [...store.devices.values()].filter((d) => d.personId === personId);

  function relation(device, request) {
    const member = staffFor(device);
    return {
      owner: device.personId === request.personId,
      approver: Boolean(member?.approver && request.approverId === member.id),
      admin: Boolean(member?.admin && request.approvedAt),
    };
  }

  function canSee(device, request) {
    const rel = relation(device, request);
    return rel.owner || rel.approver || rel.admin;
  }

  const audienceOf = (request) =>
    [...store.devices.values()].filter((d) => canSee(d, request)).map((d) => d.id);

  function actorFor(device, as) {
    const member = staffFor(device);
    return {
      name: member ? member.name : device.name,
      as,
      staffId: member?.id ?? null,
      deviceId: device.id,
      deviceName: device.name,
    };
  }

  // ------------------------------------------------------------------- views

  const viewStaff = (m) => ({ id: m.id, name: m.name, approver: m.approver, admin: m.admin });
  const roster = () => book.activeStaff().map(viewStaff).sort((a, b) => a.name.localeCompare(b.name));
  const viewMe = (device) => {
    const member = staffFor(device);
    return member ? viewStaff(member) : null;
  };

  function viewEntry(entry, { full = false } = {}) {
    return {
      seq: entry.seq,
      at: entry.at,
      by: entry.actor.name,
      as: entry.actor.as,
      device: entry.actor.deviceName,
      action: entry.action,
      text: entry.text,
      changes: entry.changes,
      note: entry.note,
      ...(full ? { targets: entry.targets } : {}),
    };
  }

  function viewRequest(request, device) {
    const rel = relation(device, request);
    const approver = book.staff.get(request.approverId);
    // The latest step, not counting comments (they show in the thread itself).
    const history = log.forTarget(`request:${request.id}`);
    let last = null;
    for (let i = history.length - 1; i >= 0 && !last; i--) {
      if (!COMMENT_ACTIONS.has(history[i].action)) last = history[i];
    }
    return {
      id: request.id,
      number: request.number,
      kind: request.kind,
      title: request.title,
      link: request.link,
      specs: request.specs,
      shop: request.shop,
      quantity: request.quantity,
      unit: request.unit,
      department: request.department,
      neededBy: request.neededBy,
      urgent: request.urgent,
      reason: request.reason,
      estPrice: request.estPrice,
      // The name changes with each new picture, so browsers never show an old one.
      image: request.image ? `/api/requests/${request.id}/image?v=${path.parse(request.image).name.split('-').pop()}` : null,
      requester: { name: request.requesterName, personId: request.personId },
      approver: {
        id: request.approverId,
        name: approver?.name ?? request.approverName,
        active: Boolean(approver && !approver.removedAt && approver.approver),
      },
      status: request.status,
      statusLabel: statusLabel(request),
      closed: CLOSED.has(request.status),
      purchase: request.purchase ?? null,
      arrival: request.arrival ?? null,
      hold: request.hold ?? null,
      createdAt: request.createdAt,
      updatedAt: request.updatedAt,
      approvedAt: request.approvedAt ?? null,
      closedAt: request.closedAt ?? null,
      roles: rel,
      actions: availableActions(rel, request),
      last: last ? { ...viewEntry(last), mine: isSamePerson(last.actor, device) } : null,
    };
  }

  /** Was this done by the person looking (on this or a linked device, or signed in as the same staff)? */
  function isSamePerson(actor, device) {
    if (actor.deviceId === device.id) return true;
    if (actor.staffId && actor.staffId === device.staffId) return true;
    const other = store.devices.get(actor.deviceId);
    return Boolean(other && other.personId === device.personId);
  }

  const openRequestsFor = (device) =>
    [...book.requests.values()]
      .filter((r) => !CLOSED.has(r.status) && canSee(device, r))
      .map((r) => viewRequest(r, device));

  /** The order tracker's part of what a device is told when it connects. */
  function snapshotFor(device) {
    return {
      staff: viewMe(device),
      roster: roster(),
      person: { id: device.personId, devices: devicesOf(device.personId).length },
      requests: openRequestsFor(device),
    };
  }

  // ----------------------------------------------------------- live updates

  function announce(request, before = []) {
    const after = audienceOf(request);
    hub.send(after, (id) => {
      const device = store.devices.get(id);
      return device ? { type: 'request', request: viewRequest(request, device) } : null;
    });
    const gone = before.filter((id) => !after.includes(id));
    if (gone.length) hub.send(gone, { type: 'request-gone', id: request.id });
  }

  /** Tells devices to take a fresh look: their role or person changed. */
  function resync(ids) {
    hub.send(ids, (id) => {
      const device = store.devices.get(id);
      return device ? { type: 'orders', ...snapshotFor(device) } : null;
    });
  }

  function staffChanged(member) {
    hub.send('all', { type: 'roster', roster: roster() });
    const devices = [...store.devices.values()].filter((d) => d.staffId === member.id);
    for (const device of devices) {
      // A removed member, or one whose PIN changed, is no longer signed in.
      if (!staffFor(device) && device.staffId) {
        device.staffId = null;
        device.staffPinVersion = null;
      }
    }
    store.scheduleSave();
    resync(devices.map((d) => d.id));
    // Requesters see whether their approver is still available.
    for (const request of book.requests.values()) {
      if (request.approverId === member.id && !CLOSED.has(request.status)) announce(request);
    }
  }

  // --------------------------------------------------------------- helpers

  function findRequest(req) {
    const request = book.requests.get(req.params.id);
    if (!request || !canSee(req.device, request)) throw new HttpError(404, 'That request is not available.');
    return request;
  }

  /** Checks a picture token from a link lookup before anything is changed. */
  function checkImageToken(body) {
    if (body?.imageToken && !previewer.imagePath(body.imageToken)) {
      throw new HttpError(400, 'The product picture is no longer available. Look up the link again, or remove the picture.');
    }
  }

  /** Gives a request the looked-up picture, or removes its picture. Returns the change, or null. */
  function applyImage(request, body) {
    const old = request.image ?? null;
    if (body?.imageToken) {
      const name = `${request.id}-${crypto.randomBytes(4).toString('hex')}${path.extname(body.imageToken)}`;
      fs.copyFileSync(previewer.imagePath(body.imageToken), path.join(imagesDir, name));
      request.image = name;
    } else if (body?.removeImage === true && old) {
      request.image = null;
    } else {
      return null;
    }
    if (old) fs.rmSync(path.join(imagesDir, old), { force: true });
    return { field: 'picture', from: old ? 'a picture' : null, to: request.image ? (old ? 'a new picture' : 'a picture') : null };
  }

  function sendImage(res, file) {
    const type = IMAGE_TYPES[path.extname(file).slice(1)];
    if (!type || !fs.existsSync(file)) throw new HttpError(404, 'There is no picture.');
    res.set({
      'Content-Type': type,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'private, max-age=86400',
    });
    res.sendFile(file);
  }

  function sendCsv(res, name, header, rows) {
    const day = new Date().toISOString().slice(0, 10);
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${name}-${day}.csv"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.send(toCsv(header, rows));
  }

  /** Requests admins can see: everything that was approved. */
  const adminRequests = () => [...book.requests.values()].filter((r) => r.approvedAt).sort((a, b) => a.number - b.number);

  function requireAdmin(device) {
    const member = staffFor(device);
    if (!member?.admin) throw new HttpError(403, 'Only admins can do this. Sign in with your admin PIN first.');
    return member;
  }

  function checkApprover(id, device) {
    const member = book.staff.get(String(id ?? ''));
    if (!member || member.removedAt || !member.approver) {
      throw new HttpError(400, 'Choose who should approve this.');
    }
    const self = devicesOf(device.personId).some((d) => staffFor(d)?.id === member.id);
    if (self || staffFor(device)?.id === member.id) {
      throw new HttpError(400, 'You cannot approve your own request. Choose another approver.');
    }
    return member;
  }

  function checkStaffName(name, except = null) {
    const clean = cleanLine(name, 60);
    if (!clean) throw new HttpError(400, 'Enter a name.');
    const clash = book
      .activeStaff()
      .some((m) => m.id !== except && m.name.toLowerCase() === clean.toLowerCase());
    if (clash) throw new HttpError(409, 'Someone with that name is already on the list.');
    return clean;
  }

  const adminCount = (except = null) => book.activeStaff().filter((m) => m.admin && m.id !== except).length;

  const label = (request) => `#${request.number} ${request.title}`;

  /** Field changes as people read them: approvers and requesters by name. */
  function readableChanges(changes) {
    return changes.map((change) => {
      if (change.field === 'approverId') {
        const name = (id) => (id ? (book.staff.get(id)?.name ?? 'someone') : null);
        return { field: FIELD_LABELS.approverId, from: name(change.from), to: name(change.to) };
      }
      if (change.field === 'status') {
        return { field: FIELD_LABELS.status, from: STATUS_LABELS[change.from] ?? change.from, to: STATUS_LABELS[change.to] ?? change.to };
      }
      return { ...change, field: FIELD_LABELS[change.field] ?? change.field };
    });
  }

  function moveRequest(request, toDevice, actor) {
    const before = audienceOf(request);
    const fromName = request.requesterName;
    request.personId = toDevice.personId;
    request.requesterName = toDevice.name;
    request.updatedAt = Date.now();
    book.scheduleSave();
    log.add({
      actor,
      action: 'request.moved',
      targets: [`request:${request.id}`],
      text: `Moved ${label(request)} to ${toDevice.name}`,
      changes: [{ field: FIELD_LABELS.personId, from: fromName, to: toDevice.name }],
    });
    announce(request, before);
  }

  /**
   * Devices that must not be forgotten for being away long: whoever made a
   * request (or they would lose it) and approvers and admins.
   */
  function keptDevices() {
    const people = new Set([...book.requests.values()].map((r) => r.personId));
    return new Set([...store.devices.values()].filter((d) => d.staffId || people.has(d.personId)).map((d) => d.id));
  }

  // ------------------------------------------------------- comments (req:*)

  // Each request has a thread that reuses the file sharing: channel "req:<id>".
  store.channelHooks = {
    resolve(key, me) {
      const request = book.requests.get(key.slice(4));
      if (!request || !canSee(me, request)) throw new HttpError(404, 'That request is not available.');
      return { channel: key, type: 'request', request };
    },
    canAccess(channel, deviceId) {
      const request = book.requests.get(channel.slice(4));
      const device = store.devices.get(deviceId);
      return Boolean(request && device && canSee(device, request));
    },
    audience(channel) {
      const request = book.requests.get(channel.slice(4));
      return request ? audienceOf(request) : [];
    },
  };

  function commentRole(device, request) {
    const rel = relation(device, request);
    return rel.owner ? 'requester' : rel.approver ? 'approver' : rel.admin ? 'admin' : 'requester';
  }

  function onComment(item, device) {
    const request = book.requests.get(item.channel.slice(4));
    if (!request) return;
    const files = item.files.map((f) => f.path);
    const what = files.length ? (item.text ? 'Commented with files on' : 'Added files to') : 'Commented on';
    log.add({
      actor: actorFor(device, commentRole(device, request)),
      action: 'request.commented',
      targets: [`request:${request.id}`],
      text: `${what} ${label(request)}`,
      note: [item.text.slice(0, 500), files.length ? `Files: ${files.slice(0, 20).join(', ')}` : '']
        .filter(Boolean)
        .join('\n'),
    });
  }

  function onCommentDeleted(item, device) {
    const request = book.requests.get(item.channel.slice(4));
    if (!request) return;
    log.add({
      actor: actorFor(device, commentRole(device, request)),
      action: 'request.comment-deleted',
      targets: [`request:${request.id}`],
      text: `Deleted a comment on ${label(request)}`,
      note: [item.text.slice(0, 500), item.files.length ? `Files: ${item.files.map((f) => f.path).join(', ')}` : '']
        .filter(Boolean)
        .join('\n'),
    });
  }

  /** The role a comment is shown with, such as "Admin". */
  function commentBadge(device, channel) {
    const request = book.requests.get(channel.slice(4));
    if (!request) return null;
    const role = commentRole(device, request);
    return role === 'requester' ? 'Requester' : role === 'approver' ? 'Approver' : 'Admin';
  }

  // ------------------------------------------------------------------ routes

  function mount(app, { auth, json, adminOnly }) {
    // --- staff: sign in, sign out, own PIN

    app.get('/api/staff', auth, (req, res) => {
      res.json({ roster: roster(), me: viewMe(req.device) });
    });

    app.post('/api/staff/signin', auth, json, (req, res) => {
      const member = book.staff.get(String(req.body?.staffId ?? ''));
      if (!member || member.removedAt) throw new HttpError(404, 'Choose your name from the list.');
      const key = `${req.device.id}:${member.id}`;
      if (signinDeviceLimit.blocked(key) || signinStaffLimit.blocked(member.id)) {
        throw new HttpError(429, 'Too many wrong PINs. Wait a few minutes and try again.');
      }
      if (!book.checkPin(member, String(req.body?.pin ?? ''))) {
        signinDeviceLimit.fail(key);
        signinStaffLimit.fail(member.id);
        throw new HttpError(403, 'That PIN is not right.');
      }
      req.device.staffId = member.id;
      req.device.staffPinVersion = member.pinVersion;
      if (!req.device.custom) {
        store.renameDevice(req.device, member.name);
        hub.send('all', { type: 'device', device: viewDevice(req.device) });
      }
      store.scheduleSave();
      log.add({
        actor: actorFor(req.device, member.admin ? 'admin' : 'approver'),
        action: 'staff.signed-in',
        targets: [`staff:${member.id}`],
        text: `${member.name} signed in on ${req.device.name}`,
      });
      resync([req.device.id]);
      res.json(snapshotFor(req.device));
    });

    app.post('/api/staff/signout', auth, (req, res) => {
      const member = staffFor(req.device);
      if (member) {
        log.add({
          actor: actorFor(req.device, member.admin ? 'admin' : 'approver'),
          action: 'staff.signed-out',
          targets: [`staff:${member.id}`],
          text: `${member.name} signed out on ${req.device.name}`,
        });
      }
      req.device.staffId = null;
      req.device.staffPinVersion = null;
      store.scheduleSave();
      resync([req.device.id]);
      res.json(snapshotFor(req.device));
    });

    app.post('/api/staff/me/pin', auth, json, (req, res) => {
      const member = staffFor(req.device);
      if (!member) throw new HttpError(403, 'Sign in first.');
      const key = `${req.device.id}:${member.id}`;
      if (signinDeviceLimit.blocked(key)) throw new HttpError(429, 'Too many wrong PINs. Wait a minute and try again.');
      if (!book.checkPin(member, String(req.body?.current ?? ''))) {
        signinDeviceLimit.fail(key);
        throw new HttpError(403, 'Your current PIN is not right.');
      }
      book.setPin(member, checkPin(req.body?.pin));
      req.device.staffPinVersion = member.pinVersion; // this device stays signed in
      log.add({
        actor: actorFor(req.device, member.admin ? 'admin' : 'approver'),
        action: 'staff.pin-changed',
        targets: [`staff:${member.id}`],
        text: `${member.name} changed their PIN`,
      });
      staffChanged(member);
      res.json({ ok: true });
    });

    // --- staff: managed by admins in the page

    app.post('/api/staff', auth, json, (req, res) => {
      const admin = requireAdmin(req.device);
      const approver = Boolean(req.body?.approver);
      const isAdmin = Boolean(req.body?.admin);
      if (!approver && !isAdmin) throw new HttpError(400, 'Choose at least one role.');
      const member = book.addStaff({
        name: checkStaffName(req.body?.name),
        approver,
        admin: isAdmin,
        pin: checkPin(req.body?.pin),
      });
      log.add({
        actor: actorFor(req.device, 'admin'),
        action: 'staff.added',
        targets: [`staff:${member.id}`],
        text: `${admin.name} added ${member.name} as ${rolesText(member)}`,
      });
      staffChanged(member);
      res.status(201).json({ member: viewStaff(member) });
    });

    app.patch('/api/staff/:id', auth, json, (req, res) => {
      const admin = requireAdmin(req.device);
      const member = book.staff.get(req.params.id);
      if (!member || member.removedAt) throw new HttpError(404, 'That person is no longer on the list.');
      const next = {
        name: req.body?.name === undefined ? member.name : checkStaffName(req.body.name, member.id),
        approver: req.body?.approver === undefined ? member.approver : Boolean(req.body.approver),
        admin: req.body?.admin === undefined ? member.admin : Boolean(req.body.admin),
      };
      if (member.admin && !next.admin && adminCount(member.id) === 0) {
        throw new HttpError(409, 'Pigeon needs at least one admin. Make someone else an admin first.');
      }
      if (!next.approver && !next.admin) throw new HttpError(400, 'Choose at least one role, or remove the person instead.');
      const changes = [];
      if (next.name !== member.name) changes.push({ field: 'Name', from: member.name, to: next.name });
      if (next.approver !== member.approver) changes.push({ field: 'Approver', from: member.approver ? 'yes' : 'no', to: next.approver ? 'yes' : 'no' });
      if (next.admin !== member.admin) changes.push({ field: 'Admin', from: member.admin ? 'yes' : 'no', to: next.admin ? 'yes' : 'no' });
      if (changes.length) {
        Object.assign(member, next);
        book.scheduleSave();
        log.add({
          actor: actorFor(req.device, 'admin'),
          action: 'staff.changed',
          targets: [`staff:${member.id}`],
          text: `${admin.name} changed ${member.name}: now ${rolesText(member)}`,
          changes,
        });
        staffChanged(member);
      }
      res.json({ member: viewStaff(member) });
    });

    app.post('/api/staff/:id/pin', auth, json, (req, res) => {
      const admin = requireAdmin(req.device);
      const member = book.staff.get(req.params.id);
      if (!member || member.removedAt) throw new HttpError(404, 'That person is no longer on the list.');
      book.setPin(member, checkPin(req.body?.pin));
      if (member.id === admin.id) req.device.staffPinVersion = member.pinVersion;
      log.add({
        actor: actorFor(req.device, 'admin'),
        action: 'staff.pin-reset',
        targets: [`staff:${member.id}`],
        text: `${admin.name} set a new PIN for ${member.name}`,
      });
      staffChanged(member);
      res.json({ ok: true });
    });

    app.delete('/api/staff/:id', auth, (req, res) => {
      const admin = requireAdmin(req.device);
      const member = book.staff.get(req.params.id);
      if (!member || member.removedAt) throw new HttpError(404, 'That person is no longer on the list.');
      if (member.admin && adminCount(member.id) === 0) {
        throw new HttpError(409, 'Pigeon needs at least one admin. Make someone else an admin first.');
      }
      member.removedAt = Date.now();
      book.scheduleSave();
      log.add({
        actor: actorFor(req.device, 'admin'),
        action: 'staff.removed',
        targets: [`staff:${member.id}`],
        text: `${admin.name} removed ${member.name}`,
      });
      staffChanged(member);
      res.json({ ok: true });
    });

    // --- linking devices into one person

    app.post('/api/link/start', auth, (req, res) => {
      const now = Date.now();
      for (const [code, entry] of linkCodes) {
        if (entry.expires <= now || entry.deviceId === req.device.id) linkCodes.delete(code);
      }
      let code;
      do code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
      while (linkCodes.has(code));
      const entry = {
        code,
        token: crypto.randomBytes(18).toString('base64url'),
        personId: req.device.personId,
        deviceId: req.device.id,
        expires: now + LINK_CODE_MS,
      };
      linkCodes.set(code, entry);
      res.json({ code, token: entry.token, expiresAt: entry.expires });
    });

    app.post('/api/link/claim', auth, json, (req, res) => {
      if (linkDeviceLimit.blocked(req.device.id) || linkAllLimit.blocked('all')) {
        throw new HttpError(429, 'Too many tries. Wait a few minutes and try again.');
      }
      const code = String(req.body?.code ?? '').replace(/\D/g, '');
      const token = String(req.body?.token ?? '');
      const entry = token
        ? [...linkCodes.values()].find((e) => e.token === token)
        : linkCodes.get(code);
      if (!entry || entry.expires <= Date.now()) {
        linkDeviceLimit.fail(req.device.id);
        linkAllLimit.fail('all');
        throw new HttpError(404, 'That code is not right, or it has expired. Make a new one on your other device.');
      }
      const issuer = store.devices.get(entry.deviceId);
      if (!issuer) throw new HttpError(410, 'The other device is no longer known. Make a new code.');
      if (issuer.id === req.device.id) {
        throw new HttpError(400, 'Open this code on the other phone or computer, not on this one.');
      }
      linkCodes.delete(entry.code);

      const device = req.device;
      const oldPerson = device.personId;
      const affected = new Set([device.id, ...devicesOf(issuer.personId).map((d) => d.id)]);
      if (oldPerson !== issuer.personId) {
        device.personId = issuer.personId;
        device.name = issuer.name;
        device.custom = issuer.custom;
        store.scheduleSave();
        hub.send('all', { type: 'device', device: viewDevice(device) });
        log.add({
          actor: actorFor(device, 'requester'),
          action: 'device.linked',
          targets: [`person:${issuer.personId}`],
          text: `Linked a ${device.kind} device to ${issuer.name}`,
        });
        // Requests made on this device alone come along.
        if (devicesOf(oldPerson).length === 0) {
          for (const request of book.requests.values()) {
            if (request.personId === oldPerson) moveRequest(request, device, actorFor(device, 'requester'));
          }
        }
      }
      resync([...affected]);
      res.json({ ...snapshotFor(device), me: { ...viewDevice(device), custom: device.custom } });
    });

    app.get('/api/me/devices', auth, (req, res) => {
      res.json({
        devices: devicesOf(req.device.personId)
          .sort((a, b) => b.lastSeen - a.lastSeen)
          .map((d) => ({ ...viewDevice(d), current: d.id === req.device.id })),
      });
    });

    app.delete('/api/me/devices/:id', auth, (req, res) => {
      const target = store.devices.get(req.params.id);
      if (!target || target.personId !== req.device.personId) {
        throw new HttpError(404, 'That device is not linked to you.');
      }
      if (devicesOf(target.personId).length < 2) {
        throw new HttpError(400, 'This is your only device, so there is nothing to unlink.');
      }
      const affected = devicesOf(target.personId).map((d) => d.id);
      log.add({
        actor: actorFor(req.device, 'requester'),
        action: 'device.unlinked',
        targets: [`person:${target.personId}`],
        text: `Unlinked ${target.name}'s ${target.kind} device`,
      });
      target.personId = target.id;
      store.scheduleSave();
      resync(affected);
      res.json({ ok: true });
    });

    // --- requests

    app.get('/api/requests', auth, (req, res) => {
      const scope = String(req.query.scope ?? 'open');
      const limit = Math.min(200, Math.max(1, Number.parseInt(req.query.limit, 10) || 50));
      const before = Number(req.query.before) > 0 ? Number(req.query.before) : Infinity;
      const list = [...book.requests.values()]
        .filter((r) => canSee(req.device, r))
        .filter((r) => (scope === 'closed' ? CLOSED.has(r.status) : scope === 'all' ? true : !CLOSED.has(r.status)))
        .filter((r) => r.updatedAt < before)
        .sort((a, b) => b.updatedAt - a.updatedAt);
      res.json({
        requests: list.slice(0, limit).map((r) => viewRequest(r, req.device)),
        hasMore: list.length > limit,
      });
    });

    app.get('/api/requests/departments', auth, (_req, res) => {
      const counts = new Map();
      for (const request of book.requests.values()) {
        const key = request.department.toLowerCase();
        const entry = counts.get(key) ?? { name: request.department, count: 0 };
        entry.count++;
        counts.set(key, entry);
      }
      res.json({
        departments: [...counts.values()].sort((a, b) => b.count - a.count).map((e) => e.name).slice(0, 200),
      });
    });

    app.get('/api/requests/:id', auth, (req, res) => {
      const request = findRequest(req);
      res.json({
        request: viewRequest(request, req.device),
        history: log.forTarget(`request:${request.id}`).map((e) => viewEntry(e)),
      });
    });

    app.post('/api/requests', auth, json, (req, res) => {
      const device = req.device;
      if (!device.custom && !staffFor(device)) {
        throw new HttpError(400, 'Set your real name first, so the approver knows who is asking.');
      }
      const fields = cleanRequestFields(req.body);
      const approver = checkApprover(req.body?.approverId, device);
      checkImageToken(req.body);
      const now = Date.now();
      const request = book.addRequest({
        ...fields,
        image: null,
        personId: device.personId,
        requesterName: staffFor(device)?.name ?? device.name,
        requesterDeviceId: device.id,
        approverId: approver.id,
        approverName: approver.name,
        status: 'pending',
        purchase: null,
        arrival: null,
        hold: null,
        createdAt: now,
        updatedAt: now,
        approvedAt: null,
        closedAt: null,
      });
      log.add({
        actor: actorFor(device, 'requester'),
        action: 'request.created',
        targets: [`request:${request.id}`],
        text: `Requested ${label(request)}`,
        changes: readableChanges([
          ...diff({}, { ...request }, [...REQUEST_FIELDS, 'approverId']),
          ...[applyImage(request, req.body)].filter(Boolean),
        ]),
      });
      if (request.image) book.scheduleSave();
      announce(request);
      res.status(201).json({ request: viewRequest(request, device) });
    });

    app.patch('/api/requests/:id', auth, json, (req, res) => {
      const request = findRequest(req);
      const rel = relation(req.device, request);
      if (!availableActions(rel, request).includes('edit')) {
        throw new HttpError(
          rel.owner ? 409 : 403,
          rel.owner ? 'This request can no longer be changed.' : 'Only the requester can change this request.',
        );
      }
      const fields = cleanRequestFields(req.body);
      const approver = checkApprover(req.body?.approverId, req.device);
      checkImageToken(req.body);
      const next = { ...request, ...fields, approverId: approver.id };
      const changes = diff(request, next, [...REQUEST_FIELDS, 'approverId']);
      const resubmit = request.status === 'changes';
      const pictureChange = Boolean(req.body?.imageToken) || (req.body?.removeImage === true && request.image);
      if (!changes.length && !resubmit && !pictureChange) return res.json({ request: viewRequest(request, req.device) });

      const before = audienceOf(request);
      Object.assign(request, fields, { approverId: approver.id, approverName: approver.name });
      const picture = applyImage(request, req.body);
      if (picture) changes.push(picture);
      if (resubmit) {
        request.status = 'pending';
        changes.push({ field: 'status', from: 'changes', to: 'pending' });
      }
      request.updatedAt = Date.now();
      book.scheduleSave();
      log.add({
        actor: actorFor(req.device, 'requester'),
        action: resubmit ? 'request.resubmitted' : 'request.edited',
        targets: [`request:${request.id}`],
        text: `${resubmit ? 'Changed and sent again' : 'Edited'} ${label(request)}`,
        changes: readableChanges(changes),
        note: cleanLine(req.body?.note, 2000),
      });
      announce(request, before);
      res.json({ request: viewRequest(request, req.device) });
    });

    app.post('/api/requests/:id/steps/:action', auth, json, (req, res) => {
      const { action } = req.params;
      if (!ACTIONS[action] && action !== 'edit-purchase') throw new HttpError(404, 'Unknown step.');
      const request = findRequest(req);
      const rel = relation(req.device, request);
      if (!availableActions(rel, request).includes(action)) {
        const allowedRole = action === 'edit-purchase' ? rel.admin : rel[ACTIONS[action].who];
        throw new HttpError(
          allowedRole ? 409 : 403,
          allowedRole
            ? `This step is not possible now: the request is "${statusLabel(request)}".`
            : 'You cannot take this step on this request.',
        );
      }
      const note = cleanNote(action, req.body);
      const fields = cleanStepFields(action, request, req.body);
      const now = Date.now();
      const actor = actorFor(req.device, action === 'edit-purchase' ? 'admin' : ACTIONS[action].who === 'owner' ? 'requester' : ACTIONS[action].who);
      const before = audienceOf(request);
      const previousPurchase = { ...(request.purchase ?? {}) };
      const previousArrival = { ...(request.arrival ?? {}) };
      const fromStatus = request.status;

      switch (action) {
        case 'approve':
          request.approvedAt = now;
          break;
        case 'order':
          request.purchase = { vendor: '', shop: '', orderNo: '', expectedDate: null, trackingUrl: '', ...fields, at: now, by: actor.name };
          request.arrival = null;
          break;
        case 'ship':
          request.purchase = {
            ...request.purchase,
            trackingUrl: fields.trackingUrl || request.purchase.trackingUrl,
            expectedDate: fields.expectedDate ?? request.purchase.expectedDate,
            shippedAt: now,
          };
          break;
        case 'arrive':
          request.arrival = { location: fields.location, at: now, by: actor.name };
          break;
        case 'hold':
          request.hold = { from: request.status, reason: note, at: now };
          break;
        case 'edit-purchase':
          request.purchase = { ...request.purchase, ...fields };
          break;
        default:
      }
      if (action === 'resume') {
        request.status = request.hold?.from ?? 'approved';
        request.hold = null;
      } else if (action !== 'edit-purchase') {
        request.status = ACTIONS[action].to;
        if (action !== 'hold') request.hold = null;
      }
      request.closedAt = CLOSED.has(request.status) ? now : null;
      request.updatedAt = now;

      const changes = [
        ...diff(previousPurchase, request.purchase ?? {}, PURCHASE_FIELDS),
        ...diff(previousArrival, request.arrival ?? {}, ['location']),
      ];
      if (fromStatus !== request.status) changes.unshift({ field: 'status', from: fromStatus, to: request.status });
      if (action === 'edit-purchase' && changes.length === 0) {
        return res.json({ request: viewRequest(request, req.device) });
      }
      book.scheduleSave();
      const verb = action === 'order' && request.kind === 'market' ? 'Bought' : STEP_VERBS[action];
      log.add({
        actor,
        action: `request.${action}`,
        targets: [`request:${request.id}`],
        text: `${verb} ${label(request)}`,
        changes: readableChanges(changes),
        note,
      });
      announce(request, before);
      res.json({ request: viewRequest(request, req.device) });
    });

    app.post('/api/requests/:id/move', auth, json, (req, res) => {
      const request = findRequest(req);
      requireAdmin(req.device);
      if (!availableActions(relation(req.device, request), request).includes('move')) {
        throw new HttpError(409, 'Finished requests cannot be moved.');
      }
      const target = store.devices.get(String(req.body?.deviceId ?? ''));
      if (!target) throw new HttpError(404, 'Choose the person to move it to.');
      moveRequest(request, target, actorFor(req.device, 'admin'));
      res.json({ request: viewRequest(request, req.device) });
    });

    // --- product names and pictures from links

    app.post('/api/link-preview', auth, json, async (req, res) => {
      if (previewLimit.blocked(req.device.id)) {
        throw new HttpError(429, 'Too many links looked up. Wait a few minutes and type the name instead.');
      }
      previewLimit.fail(req.device.id);
      res.json(await previewer.preview(req.body?.url));
    });

    app.get('/api/link-preview/:token', auth, (req, res) => {
      const file = previewer.imagePath(req.params.token);
      if (!file) throw new HttpError(404, 'That picture is no longer available.');
      sendImage(res, file);
    });

    app.get('/api/requests/:id/image', auth, (req, res) => {
      const request = findRequest(req);
      if (!request.image) throw new HttpError(404, 'This request has no picture.');
      sendImage(res, path.join(imagesDir, request.image));
    });

    // --- spending and spreadsheets, for admins

    app.get('/api/reports/spending', auth, (req, res) => {
      requireAdmin(req.device);
      res.json(spendingReport(adminRequests(), parseRange(req.query)));
    });

    app.get('/api/reports/purchases.csv', auth, (req, res) => {
      requireAdmin(req.device);
      const range = parseRange(req.query);
      const rows = adminRequests()
        .filter((r) => isSpend(r) && r.purchase.at >= range.from && r.purchase.at <= range.to)
        .sort((a, b) => a.purchase.at - b.purchase.at)
        .map(requestRow);
      sendCsv(res, 'pigeon-purchases', REQUEST_COLUMNS, rows);
    });

    app.get('/api/requests.csv', auth, (req, res) => {
      requireAdmin(req.device);
      sendCsv(res, 'pigeon-requests', REQUEST_COLUMNS, adminRequests().map(requestRow));
    });

    app.get('/api/log.csv', auth, (req, res) => {
      requireAdmin(req.device);
      sendCsv(res, 'pigeon-log', LOG_COLUMNS, log.entries.map(logRow));
    });

    // --- the log, for admins

    app.get('/api/log', auth, (req, res) => {
      requireAdmin(req.device);
      const limit = Math.min(500, Math.max(1, Number.parseInt(req.query.limit, 10) || 100));
      const before = Number(req.query.before) > 0 ? Number(req.query.before) : Infinity;
      const query = String(req.query.q ?? '').trim().toLowerCase();
      const out = [];
      for (let i = log.entries.length - 1; i >= 0 && out.length <= limit; i--) {
        const entry = log.entries[i];
        if (entry.seq >= before) continue;
        if (query) {
          const hay = `${entry.text}\n${entry.actor.name}\n${entry.actor.deviceName ?? ''}\n${entry.note}`.toLowerCase();
          if (!hay.includes(query)) continue;
        }
        out.push(entry);
      }
      res.json({
        entries: out.slice(0, limit).map((e) => viewEntry(e, { full: true })),
        hasMore: out.length > limit,
        problem: log.problem,
      });
    });

    // --- the admin tool on the server machine (npm run admin)

    app.get('/api/admin/staff', adminOnly, (_req, res) => {
      res.json({
        staff: [...book.staff.values()].map((m) => ({
          ...viewStaff(m),
          createdAt: m.createdAt,
          removedAt: m.removedAt,
          devices: [...store.devices.values()].filter((d) => staffFor(d)?.id === m.id).length,
        })),
      });
    });

    app.post('/api/admin/staff', adminOnly, json, (req, res) => {
      const approver = Boolean(req.body?.approver);
      const isAdmin = Boolean(req.body?.admin);
      if (!approver && !isAdmin) throw new HttpError(400, 'Give a role: admin, approver, or both.');
      const pin = generatedPin();
      const member = book.addStaff({ name: checkStaffName(req.body?.name), approver, admin: isAdmin, pin });
      log.add({
        actor: SERVER_ACTOR,
        action: 'staff.added',
        targets: [`staff:${member.id}`],
        text: `Added ${member.name} as ${rolesText(member)}`,
      });
      staffChanged(member);
      res.status(201).json({ member: viewStaff(member), pin });
    });

    app.post('/api/admin/staff/:id/pin', adminOnly, (req, res) => {
      const member = book.staff.get(req.params.id);
      if (!member || member.removedAt) throw new HttpError(404, 'Nobody on the list has that id.');
      const pin = generatedPin();
      book.setPin(member, pin);
      log.add({
        actor: SERVER_ACTOR,
        action: 'staff.pin-reset',
        targets: [`staff:${member.id}`],
        text: `Set a new PIN for ${member.name}`,
      });
      staffChanged(member);
      res.json({ member: viewStaff(member), pin });
    });

    app.delete('/api/admin/staff/:id', adminOnly, (req, res) => {
      const member = book.staff.get(req.params.id);
      if (!member || member.removedAt) throw new HttpError(404, 'Nobody on the list has that id.');
      member.removedAt = Date.now();
      book.scheduleSave();
      log.add({
        actor: SERVER_ACTOR,
        action: 'staff.removed',
        targets: [`staff:${member.id}`],
        text: `Removed ${member.name}`,
      });
      staffChanged(member);
      res.json({ ok: true, adminsLeft: adminCount() });
    });

    app.post('/api/admin/requests/move', adminOnly, json, (req, res) => {
      const from = String(req.body?.from ?? '');
      const fromPerson = store.devices.get(from)?.personId ?? from;
      const target = store.devices.get(String(req.body?.to ?? ''));
      if (!target) throw new HttpError(404, 'No device has the id given as "to". See: npm run admin -- people');
      let moved = 0;
      for (const request of book.requests.values()) {
        if (request.personId === fromPerson && request.personId !== target.personId) {
          moveRequest(request, target, SERVER_ACTOR);
          moved++;
        }
      }
      res.json({ moved });
    });
  }

  // ------------------------------------------------------------- upkeep

  async function sweep(now = new Date()) {
    for (const [code, entry] of linkCodes) if (entry.expires <= now.getTime()) linkCodes.delete(code);
    await previewer.sweep(now.getTime());
    const day = now.toISOString().slice(0, 10);
    if (day !== lastBackupDay && book.requests.size + book.staff.size > 0) {
      lastBackupDay = day;
      await book.backup(now);
    }
  }

  return {
    book,
    log,
    mount,
    snapshotFor,
    staffFor,
    onComment,
    onCommentDeleted,
    commentBadge,
    keptDevices,
    sweep,
    flush: () => book.flush(),
  };
}
