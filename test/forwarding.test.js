import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.js';

let server;

before(async () => {
  server = await startServer({ localName: 'pigeon', previousNames: ['localshare'] });
});

after(() => server.close());

const cookieFrom = (res) => (res.headers['set-cookie'] ?? [])[0]?.split(';')[0] ?? null;

test('opening the old address moves the browser to the new one as the same person', async () => {
  const { port, raw, newClient, Client } = server;
  const person = await newClient('Asha');

  const old = await raw('GET', '/', { host: `localshare.local:${port}`, cookie: person.cookie });
  assert.equal(old.status, 302);
  const location = new URL(old.headers.location);
  assert.equal(location.host, `pigeon.local:${port}`);
  assert.equal(location.pathname, '/handover');

  // The new address has no cookie yet; the handover gives it the same identity.
  const arrive = await raw('GET', `${location.pathname}${location.search}`, { host: `pigeon.local:${port}` });
  assert.equal(arrive.status, 302);
  assert.equal(arrive.headers.location, '/');
  const moved = new Client();
  moved.cookie = cookieFrom(arrive);
  assert.ok(moved.cookie, 'a cookie is set for the new address');
  assert.notEqual(moved.cookie, person.cookie, 'with a key of its own');
  assert.equal((await moved.boot()).me.id, person.me.id);
  assert.equal(moved.me.name, 'Asha');

  // The old key still works, so a page left open on the old address carries on.
  assert.equal((await person.boot()).me.id, person.me.id);

  // A handover link works once.
  const again = await raw('GET', `${location.pathname}${location.search}`, { host: `pigeon.local:${port}` });
  assert.equal(cookieFrom(again), null);
});

test('a browser that already has an identity on the new address keeps it', async () => {
  const { port, raw, newClient } = server;
  const oldSelf = await newClient('Old me');
  const newSelf = await newClient('New me');
  const old = await raw('GET', '/', { host: `localshare.local:${port}`, cookie: oldSelf.cookie });
  const location = new URL(old.headers.location);
  const arrive = await raw('GET', `${location.pathname}${location.search}`, {
    host: `pigeon.local:${port}`,
    cookie: newSelf.cookie,
  });
  assert.equal(arrive.status, 302);
  assert.equal(cookieFrom(arrive), null);
});

test('without an identity, or for other paths, the old address simply forwards', async () => {
  const { port, raw, newClient } = server;
  const plain = await raw('GET', '/', { host: `localshare.local:${port}` });
  assert.equal(plain.status, 302);
  assert.equal(plain.headers.location, `http://pigeon.local:${port}/`);

  const bogus = await raw('GET', '/handover?t=made-up', { host: `pigeon.local:${port}` });
  assert.equal(bogus.status, 302);
  assert.equal(cookieFrom(bogus), null);

  // The API keeps answering on the old address for pages that are still open there.
  const person = await newClient();
  const api = await raw('GET', '/api/items?channel=office', { host: `localshare.local:${port}`, cookie: person.cookie });
  assert.equal(api.status, 200);

  // The numeric address and the current name are never forwarded.
  assert.equal((await raw('GET', '/', { host: `127.0.0.1:${port}` })).status, 200);
  assert.equal((await raw('GET', '/', { host: `pigeon.local:${port}` })).status, 200);
});

test('the page offers the new name, not the old one', async () => {
  const { instance, newClient } = server;
  instance.setAnnouncedName('pigeon.local');
  const { app } = await newClient().then((c) => c.snapshot);
  assert.equal(app.name, 'Pigeon');
  assert.ok(app.lanUrls.every((url) => !url.includes('localshare')));
});
