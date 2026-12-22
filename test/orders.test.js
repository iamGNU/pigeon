import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, adminHeaders } from './helpers.js';
import { verifyLogFile } from '../server/auditlog.js';

let server;
let admin; // signed in as "Meera (admin)"
let approver; // signed in as "Ravi (approver)"
let requester; // "Asha", no role
let staff; // { meera, ravi } ids and PINs

/** Uses the admin tool's door (this machine plus the token file). */
async function tool(method, route, body) {
  const res = await fetch(`${server.base}/api/admin${route}`, {
    method,
    headers: { ...adminHeaders(server.dataDir), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
}

const online = (approverId, extra = {}) => ({
  kind: 'online',
  title: 'Torque wrench 1/2"',
  link: 'https://shop.example.com/torque-wrench',
  quantity: 2,
  department: 'Maintenance',
  reason: 'The old one is out of calibration.',
  estPrice: '4,500',
  approverId,
  ...extra,
});

before(async () => {
  server = await startServer();

  // The first admin can only come from the admin tool.
  const first = await tool('POST', '/staff', { name: 'Meera', admin: true });
  assert.equal(first.status, 201);
  assert.match(first.body.pin, /^\d{6}$/);
  admin = await server.newClient();
  await admin.ok('POST', '/api/staff/signin', { staffId: first.body.member.id, pin: first.body.pin });

  // Admins add approvers from the page, choosing the PIN.
  const { member } = await admin.ok('POST', '/api/staff', { name: 'Ravi', approver: true, pin: '246810' });
  approver = await server.newClient();
  await approver.ok('POST', '/api/staff/signin', { staffId: member.id, pin: '246810' });

  requester = await server.newClient('Asha');
  staff = { meera: first.body.member.id, ravi: member.id };
});

after(async () => {
  await server.close();
  fs.rmSync(server.dataDir, { recursive: true, force: true });
});

test('signing in takes the right PIN, a limited number of times', async () => {
  const someone = await server.newClient();
  const wrong = await someone.call('POST', '/api/staff/signin', { staffId: staff.ravi, pin: '000000' });
  assert.equal(wrong.status, 403);
  for (let i = 0; i < 4; i++) await someone.call('POST', '/api/staff/signin', { staffId: staff.ravi, pin: '000000' });
  const blocked = await someone.call('POST', '/api/staff/signin', { staffId: staff.ravi, pin: '246810' });
  assert.equal(blocked.status, 429, 'even the right PIN waits after five wrong ones');

  const boot = await approver.boot();
  assert.deepEqual(boot.orders.staff, { id: staff.ravi, name: 'Ravi', approver: true, admin: false });
  assert.equal(boot.me.name, 'Ravi', 'an unnamed device takes the staff name');
  assert.ok(boot.orders.roster.some((m) => m.name === 'Meera' && m.admin));
});

test('only admins manage approvers and admins, and one admin always remains', async () => {
  const notAdmin = await approver.call('POST', '/api/staff', { name: 'X', approver: true, pin: '123456' });
  assert.equal(notAdmin.status, 403);
  const shortPin = await admin.call('POST', '/api/staff', { name: 'X', approver: true, pin: '123' });
  assert.equal(shortPin.status, 400);
  const twin = await admin.call('POST', '/api/staff', { name: 'ravi', approver: true, pin: '123456' });
  assert.equal(twin.status, 409, 'names are unique');

  const lastAdmin = await admin.call('PATCH', `/api/staff/${staff.meera}`, { admin: false });
  assert.equal(lastAdmin.status, 409);
  const removeLast = await admin.call('DELETE', `/api/staff/${staff.meera}`);
  assert.equal(removeLast.status, 409);
});

test('a requester needs a real name and must not approve their own request', async () => {
  const unnamed = await server.newClient();
  const refused = await unnamed.call('POST', '/api/requests', online(staff.ravi));
  assert.equal(refused.status, 400);
  assert.match(refused.body.error, /name/);

  const self = await approver.call('POST', '/api/requests', online(staff.ravi));
  assert.equal(self.status, 400);
  assert.match(self.body.error, /own request/);

  const noLink = await requester.call('POST', '/api/requests', online(staff.ravi, { link: '' }));
  assert.equal(noLink.status, 400);
  const badLink = await requester.call('POST', '/api/requests', online(staff.ravi, { link: 'javascript:alert(1)' }));
  assert.equal(badLink.status, 400);
  const noApprover = await requester.call('POST', '/api/requests', online('nobody'));
  assert.equal(noApprover.status, 400);
});

test('a request goes from approval to arrival, and each person sees only their part', async () => {
  const stranger = await server.newClient('Someone else');
  await Promise.all([admin.connect(), approver.connect(), requester.connect()]);

  const { request } = await requester.ok('POST', '/api/requests', online(staff.ravi));
  assert.equal(request.status, 'pending');
  assert.equal(request.estPrice, 4500);
  assert.equal(request.requester.name, 'Asha');
  assert.deepEqual(request.actions, ['edit', 'withdraw']);

  // The approver hears about it; the admin and other people cannot see it yet.
  const heard = await approver.waitFor((e) => e.type === 'request' && e.request.id === request.id);
  assert.deepEqual(heard.request.actions, ['approve', 'reject', 'ask-changes']);
  assert.equal((await admin.call('GET', `/api/requests/${request.id}`)).status, 404);
  assert.equal((await stranger.call('GET', `/api/requests/${request.id}`)).status, 404);
  assert.ok(!(await admin.ok('GET', '/api/requests')).requests.some((r) => r.id === request.id));

  // Asking for changes needs a reason; the requester edits and it comes back.
  assert.equal((await approver.call('POST', `/api/requests/${request.id}/steps/ask-changes`, {})).status, 400);
  await approver.ok('POST', `/api/requests/${request.id}/steps/ask-changes`, { note: 'Get the 3/8" one too' });
  const edited = await requester.ok('PATCH', `/api/requests/${request.id}`, online(staff.ravi, { quantity: 3 }));
  assert.equal(edited.request.status, 'pending');

  // Only the assigned approver can approve; the requester cannot.
  assert.equal((await requester.call('POST', `/api/requests/${request.id}/steps/approve`, {})).status, 403);
  await approver.ok('POST', `/api/requests/${request.id}/steps/approve`, { note: 'OK' });
  const toOrder = await admin.waitFor((e) => e.type === 'request' && e.request.id === request.id);
  assert.equal(toOrder.request.status, 'approved');
  assert.ok(toOrder.request.actions.includes('order'));

  // Ordering needs where and how much.
  assert.equal((await admin.call('POST', `/api/requests/${request.id}/steps/order`, { price: 10 })).status, 400);
  assert.equal((await admin.call('POST', `/api/requests/${request.id}/steps/order`, { vendor: 'Shop' })).status, 400);
  await admin.ok('POST', `/api/requests/${request.id}/steps/order`, {
    vendor: 'Example Tools', orderNo: 'A-1001', price: '9,200.50', expectedDate: '2026-12-30',
  });
  await admin.ok('POST', `/api/requests/${request.id}/steps/ship`, { trackingUrl: 'https://track.example.com/1' });
  // Steps out of order are refused.
  assert.equal((await admin.call('POST', `/api/requests/${request.id}/steps/order`, { vendor: 'x', price: 1 })).status, 409);
  await admin.ok('POST', `/api/requests/${request.id}/steps/arrive`, { location: 'Stores, shelf B' });

  const arrived = await requester.waitFor((e) => e.type === 'request' && e.request.status === 'arrived');
  assert.deepEqual(arrived.request.actions, ['confirm', 'problem']);
  assert.equal(arrived.request.purchase.price, 9200.5);
  assert.equal(arrived.request.arrival.location, 'Stores, shelf B');

  const done = await requester.ok('POST', `/api/requests/${request.id}/steps/confirm`, {});
  assert.equal(done.request.status, 'received');
  assert.ok(done.request.closed);

  // The history tells the whole story, with names and roles.
  const { history } = await requester.ok('GET', `/api/requests/${request.id}`);
  assert.deepEqual(
    history.map((e) => `${e.by}/${e.as}/${e.action}`),
    [
      'Asha/requester/request.created',
      'Ravi/approver/request.ask-changes',
      'Asha/requester/request.resubmitted',
      'Ravi/approver/request.approve',
      'Meera/admin/request.order',
      'Meera/admin/request.ship',
      'Meera/admin/request.arrive',
      'Asha/requester/request.confirm',
    ],
  );
  assert.ok(history[2].changes.some((c) => c.field === 'Quantity' && c.from === 2 && c.to === 3));
  assert.ok(history[4].changes.some((c) => c.field === 'Price paid' && c.to === 9200.5));
  assert.equal(history[1].note, 'Get the 3/8" one too');

  for (const c of [admin, approver, requester]) c.disconnect();
});

test('local-market purchases, holds, problems and cancelling', async () => {
  const market = {
    kind: 'market', title: 'M6 bolts', specs: 'Stainless, 30 mm', shop: 'Lamington Road',
    quantity: 50, unit: 'pcs', department: 'Workshop', approverId: staff.ravi,
  };
  const { request } = await requester.ok('POST', '/api/requests', market);
  assert.equal(request.link, '');
  await approver.ok('POST', `/api/requests/${request.id}/steps/approve`, {});

  // A hold needs a reason and goes back to where it was.
  assert.equal((await admin.call('POST', `/api/requests/${request.id}/steps/hold`, {})).status, 400);
  await admin.ok('POST', `/api/requests/${request.id}/steps/hold`, { note: 'Waiting for budget' });
  const resumed = await admin.ok('POST', `/api/requests/${request.id}/steps/resume`, {});
  assert.equal(resumed.request.status, 'approved');

  // Bought at a shop: no shipping step.
  assert.equal((await admin.call('POST', `/api/requests/${request.id}/steps/order`, { price: 300 })).status, 400);
  const bought = await admin.ok('POST', `/api/requests/${request.id}/steps/order`, { shop: 'Sai Hardware', price: 300 });
  assert.equal(bought.request.statusLabel, 'Bought');
  assert.ok(!bought.request.actions.includes('ship'));
  await admin.ok('POST', `/api/requests/${request.id}/steps/arrive`, {});

  // Wrong item: the requester reports it, the admin orders again.
  assert.equal((await requester.call('POST', `/api/requests/${request.id}/steps/problem`, {})).status, 400);
  await requester.ok('POST', `/api/requests/${request.id}/steps/problem`, { note: 'These are M5' });
  const again = await admin.ok('POST', `/api/requests/${request.id}/steps/reorder`, {});
  assert.equal(again.request.status, 'approved');

  // Admins can correct the order details, and cancel with a reason.
  await admin.ok('POST', `/api/requests/${request.id}/steps/order`, { shop: 'Sai Hardware', price: 320 });
  const fixed = await admin.ok('POST', `/api/requests/${request.id}/steps/edit-purchase`, { price: 310 });
  assert.equal(fixed.request.purchase.price, 310);
  assert.equal((await admin.call('POST', `/api/requests/${request.id}/steps/cancel`, {})).status, 400);
  const cancelled = await admin.ok('POST', `/api/requests/${request.id}/steps/cancel`, { note: 'Not needed now' });
  assert.equal(cancelled.request.status, 'cancelled');
});

test('rejected and withdrawn requests never reach the admins', async () => {
  const a = (await requester.ok('POST', '/api/requests', online(staff.ravi, { title: 'Too expensive' }))).request;
  await approver.ok('POST', `/api/requests/${a.id}/steps/reject`, { note: 'Over budget' });
  const b = (await requester.ok('POST', '/api/requests', online(staff.ravi, { title: 'Changed my mind' }))).request;
  await requester.ok('POST', `/api/requests/${b.id}/steps/withdraw`, {});
  const all = (await admin.ok('GET', '/api/requests?scope=all')).requests.map((r) => r.id);
  assert.ok(!all.includes(a.id) && !all.includes(b.id));
  const mine = (await requester.ok('GET', '/api/requests?scope=closed')).requests;
  assert.equal(mine.find((r) => r.id === a.id).status, 'rejected');
});

test('changing the approver moves the request to the new approver', async () => {
  const { member } = await admin.ok('POST', '/api/staff', { name: 'Kiran', approver: true, pin: '135790' });
  const kiran = await server.newClient();
  await kiran.ok('POST', '/api/staff/signin', { staffId: member.id, pin: '135790' });
  await approver.connect();

  const { request } = await requester.ok('POST', '/api/requests', online(staff.ravi, { title: 'Moving' }));
  await approver.waitFor((e) => e.type === 'request' && e.request.id === request.id);
  await requester.ok('PATCH', `/api/requests/${request.id}`, online(member.id, { title: 'Moving' }));
  await approver.waitFor((e) => e.type === 'request-gone' && e.id === request.id);
  assert.equal((await approver.call('GET', `/api/requests/${request.id}`)).status, 404);
  assert.equal((await kiran.ok('GET', `/api/requests/${request.id}`)).request.approver.name, 'Kiran');
  approver.disconnect();

  // A new PIN signs the person out everywhere; removing them hides them from the list.
  await kiran.connect();
  await admin.ok('POST', `/api/staff/${member.id}/pin`, { pin: '999999' });
  const synced = await kiran.waitFor((e) => e.type === 'orders');
  assert.equal(synced.staff, null);
  await admin.ok('DELETE', `/api/staff/${member.id}`);
  const { request: view } = await requester.ok('GET', `/api/requests/${request.id}`);
  assert.equal(view.approver.active, false, 'the requester can see the approver is gone');
  kiran.disconnect();
});

test('a phone linked by code sees the same requests, until it is unlinked', async () => {
  const phone = await server.newClient();
  const { code, token } = await requester.ok('POST', '/api/link/start');
  assert.match(code, /^\d{6}$/);
  assert.equal((await phone.call('POST', '/api/link/claim', { code: '000000' === code ? '111111' : '000000' })).status, 404);
  assert.equal((await requester.call('POST', '/api/link/claim', { code })).status, 400, 'not on the same device');

  const linked = await phone.ok('POST', '/api/link/claim', { token });
  assert.equal(linked.person.devices, 2);
  assert.equal(linked.me.name, 'Asha');
  assert.equal(linked.me.custom, true, 'the phone counts as named');
  await phone.boot();
  assert.equal(phone.me.name, 'Asha');

  // One person, one name: renaming either device renames both.
  await phone.ok('PATCH', '/api/me', { name: 'Asha A' });
  await requester.boot();
  assert.equal(requester.me.name, 'Asha A');
  await requester.ok('PATCH', '/api/me', { name: 'Asha' });
  const mineOnPhone = (await phone.ok('GET', '/api/requests?scope=all')).requests;
  const mineOnLaptop = (await requester.ok('GET', '/api/requests?scope=all')).requests;
  assert.equal(mineOnPhone.length, mineOnLaptop.length);
  assert.ok(mineOnPhone.length > 0);
  assert.equal((await phone.call('POST', '/api/link/claim', { code })).status, 404, 'a code works once');

  const { devices } = await requester.ok('GET', '/api/me/devices');
  assert.equal(devices.length, 2);
  await requester.ok('DELETE', `/api/me/devices/${phone.me.id}`);
  assert.equal((await phone.ok('GET', '/api/requests?scope=all')).requests.length, 0);
});

test('comments on a request reach only its people, never expire, and are logged', async () => {
  const stranger = await server.newClient('Nosy');
  const { request } = await requester.ok('POST', '/api/requests', online(staff.ravi, { title: 'Commented' }));
  const channel = `req:${request.id}`;
  await approver.connect();

  const { item } = await requester.ok('POST', '/api/items', { channel, text: 'Any colour is fine', expiresIn: '1h' });
  assert.equal(item.expiresAt, null);
  assert.equal(item.badge, 'Requester');
  const heard = await approver.waitFor((e) => e.type === 'item' && e.item.channel === channel);
  assert.equal(heard.item.text, 'Any colour is fine');
  approver.disconnect();

  assert.equal((await stranger.call('GET', `/api/items?channel=${channel}`)).status, 404);
  assert.equal((await stranger.call('POST', '/api/items', { channel, text: 'hi', expiresIn: '1h' })).status, 404);
  assert.equal((await admin.call('GET', `/api/items?channel=${channel}`)).status, 404, 'not before approval');

  const quote = await approver.upload(channel, [{ name: 'quote.pdf', data: Buffer.from('%PDF-1.4 quote') }], { expiresIn: 'nonsense' });
  assert.equal(quote.status, 201);
  assert.equal(quote.body.item.expiresAt, null);
  assert.equal(quote.body.item.badge, 'Approver');

  await approver.ok('POST', `/api/requests/${request.id}/steps/approve`, {});
  assert.equal((await admin.ok('GET', `/api/items?channel=${channel}`)).items.length, 2, 'admins see it once approved');

  // Purging old shares never touches request threads.
  const purge = await fetch(`${server.base}/api/admin/purge`, {
    method: 'POST',
    headers: { ...adminHeaders(server.dataDir), 'content-type': 'application/json' },
    body: JSON.stringify({ olderThanDays: 0 }),
  });
  assert.equal(purge.status, 200);
  assert.equal((await requester.ok('GET', `/api/items?channel=${channel}`)).items.length, 2);

  const { history, request: seen } = await requester.ok('GET', `/api/requests/${request.id}`);
  assert.ok(history.some((e) => e.action === 'request.commented' && e.note.includes('Any colour')));
  assert.ok(history.some((e) => e.action === 'request.commented' && e.note.includes('quote.pdf')));

  // The latest step shown with the request skips comments, and says whose it was.
  assert.equal(seen.last.action, 'request.approve');
  assert.equal(seen.last.mine, false);
  const byApprover = (await approver.ok('GET', `/api/requests/${request.id}`)).request;
  assert.equal(byApprover.last.mine, true);
});

test('admins can read and search the whole log; others cannot', async () => {
  assert.equal((await requester.call('GET', '/api/log')).status, 403);
  const { entries } = await admin.ok('GET', '/api/log?limit=500');
  assert.ok(entries.some((e) => e.action === 'staff.added' && e.by === 'Admin tool on the server'));
  assert.ok(entries.some((e) => e.action === 'staff.signed-in'));
  assert.ok(entries[0].seq > entries[entries.length - 1].seq, 'newest first');
  const found = (await admin.ok('GET', '/api/log?q=over%20budget')).entries;
  assert.ok(found.length >= 1 && found.every((e) => `${e.text}${e.note}`.toLowerCase().includes('over budget')));
});

test('the admin tool moves requests to a new device and the log stays intact', async () => {
  const newLaptop = await server.newClient('Asha (new laptop)');
  const moved = await tool('POST', '/requests/move', { from: requester.me.id, to: newLaptop.me.id });
  assert.equal(moved.status, 200);
  assert.ok(moved.body.moved > 0);
  assert.equal((await newLaptop.ok('GET', '/api/requests?scope=all')).requests.length, moved.body.moved);

  const file = path.join(server.dataDir, 'orders-log.jsonl');
  assert.deepEqual(verifyLogFile(file).ok, true);
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  const copy = path.join(server.dataDir, 'tampered.jsonl');
  fs.writeFileSync(copy, lines.map((line, i) => (i === 2 ? line.replace('Ravi', 'Rabi') : line)).join('\n'));
  const check = verifyLogFile(copy);
  assert.equal(check.ok, false);
  assert.match(check.problem, /Line 3/);
});

test('people with requests, approvers and admins are not forgotten for being away', async () => {
  const idle = await server.newClient('Just browsing');
  const later = Date.now() + 61 * 24 * 3600 * 1000;
  server.instance.sweep(later);
  const devices = server.instance.store.devices;
  assert.ok(!devices.has(idle.me.id), 'an ordinary device is forgotten');
  assert.ok(devices.has(requester.me.id), 'a requester keeps access to their requests');
  assert.ok(devices.has(admin.me.id));
  assert.ok(devices.has(approver.me.id));
});

test('a daily backup is kept, and everything survives a restart', async () => {
  const { instance, dataDir } = server;
  await instance.orders.sweep(new Date('2026-12-22T10:00:00Z'));
  assert.ok(fs.existsSync(path.join(dataDir, 'backups', 'orders-2026-12-22.json')));

  const counts = { requests: instance.orders.book.requests.size, log: instance.orders.log.entries.length };
  await instance.close();
  server = await startServer({ dataDir });
  const back = server.instance.orders;
  assert.equal(back.book.requests.size, counts.requests);
  assert.equal(back.log.entries.length, counts.log);
  assert.equal(back.log.problem, null);

  // Sign-ins on devices survive too.
  admin.base = server.base;
  const res = await fetch(`${server.base}/api/staff`, { headers: { cookie: admin.cookie } });
  assert.equal((await res.json()).me.name, 'Meera');
});
