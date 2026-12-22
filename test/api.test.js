import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';
import WebSocket from 'ws';
import { createApp } from '../server/app.js';

let instance;
let base;
let dataDir;

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-test-'));
  instance = createApp({ port: 0, host: '127.0.0.1', dataDir, maxFileSizeMB: 1, minFreeDiskMB: 0 });
  const port = await instance.listen();
  base = `http://127.0.0.1:${port}`;
});

after(async () => {
  await instance.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

/** A pretend browser: remembers its cookie between requests. */
class Client {
  constructor() {
    this.cookie = '';
  }

  async request(method, route, { json, body, headers = {} } = {}) {
    const res = await fetch(base + route, {
      method,
      headers: {
        ...(this.cookie ? { cookie: this.cookie } : {}),
        ...(json !== undefined ? { 'content-type': 'application/json' } : {}),
        ...headers,
      },
      body: json !== undefined ? JSON.stringify(json) : body,
    });
    for (const cookie of res.headers.getSetCookie()) this.cookie = cookie.split(';')[0];
    return res;
  }

  async call(method, route, options) {
    const res = await this.request(method, route, options);
    return { status: res.status, body: await res.json() };
  }

  async boot() {
    const { status, body } = await this.call('POST', '/api/bootstrap');
    assert.equal(status, 200);
    this.me = body.me;
    return body;
  }

  /** Runs the three-step upload and returns the final response. */
  async upload(channel, files, { expiresIn = '1d', text } = {}) {
    const start = await this.call('POST', '/api/uploads', {
      json: {
        channel,
        expiresIn,
        text,
        files: files.map((f) => ({ name: f.name, path: f.path, size: f.data.length })),
      },
    });
    if (start.status !== 201) return start;
    const { uploadId } = start.body;
    for (const [index, file] of files.entries()) {
      const put = await this.call('PUT', `/api/uploads/${uploadId}/files/${index}`, { body: file.data });
      assert.equal(put.status, 200, JSON.stringify(put.body));
    }
    return this.call('POST', `/api/uploads/${uploadId}/commit`);
  }

  /** Opens the live-update connection and collects the events it receives. */
  connect() {
    const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers: { cookie: this.cookie } });
    const events = [];
    ws.on('message', (data) => {
      const text = data.toString();
      if (text !== 'pong') events.push(JSON.parse(text));
    });
    this.ws = ws;
    this.events = events;
    return new Promise((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });
  }

  /** Waits until an event matching `match` has arrived. */
  async waitFor(match, timeoutMs = 2000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const found = this.events.find(match);
      if (found) return found;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.fail(`No matching live event arrived. Got: ${JSON.stringify(this.events)}`);
  }
}

async function newClient() {
  const client = new Client();
  await client.boot();
  return client;
}

const fileExists = (id) => fs.existsSync(path.join(dataDir, 'files', id));

async function waitUntil(check, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail('Condition was not met in time.');
}

// ---------------------------------------------------------------- identity

test('a first visit gets a random name that the cookie keeps', async () => {
  const client = new Client();
  const first = await client.boot();
  assert.match(first.me.name, /^[A-Z][a-z]+ [A-Z][a-z]+/);
  assert.equal(first.me.custom, false);
  assert.ok(client.cookie.startsWith('ls_device='));

  const second = await client.boot();
  assert.equal(second.me.id, first.me.id);
  assert.equal(second.me.name, first.me.name);
});

test('the identity cookie is hidden from page scripts', async () => {
  const res = await fetch(`${base}/api/bootstrap`, { method: 'POST' });
  const cookie = res.headers.getSetCookie()[0];
  assert.match(cookie, /HttpOnly/i);
  assert.match(cookie, /SameSite=Lax/i);
});

test('requests without a cookie are refused', async () => {
  const res = await fetch(`${base}/api/items?channel=office`);
  assert.equal(res.status, 401);
});

test('a person can rename themselves and the name is cleaned up', async () => {
  const client = await newClient();
  const renamed = await client.call('PATCH', '/api/me', { json: { name: '  Priya \n  Sharma  ' } });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.body.me.name, 'Priya Sharma');
  assert.equal(renamed.body.me.custom, true);
  assert.equal((await client.boot()).me.name, 'Priya Sharma');

  const empty = await client.call('PATCH', '/api/me', { json: { name: '   ' } });
  assert.equal(empty.status, 400);
});

test('requests from another website are blocked', async () => {
  const client = await newClient();
  const res = await client.call('POST', '/api/items', {
    json: { channel: 'office', text: 'hi', expiresIn: '1d' },
    headers: { origin: 'http://evil.example' },
  });
  assert.equal(res.status, 403);
});

// ------------------------------------------------------------ office board

test('text shared on the office board reaches everyone and counts as unread', async () => {
  const alice = await newClient();
  const bob = await newClient();

  const sent = await alice.call('POST', '/api/items', {
    json: { channel: 'office', text: 'Lunch at 1?\nhttps://example.com/menu', expiresIn: '1h' },
  });
  assert.equal(sent.status, 201);
  assert.equal(sent.body.item.sender, alice.me.id);
  assert.ok(sent.body.item.expiresAt > Date.now());

  const list = await bob.call('GET', '/api/items?channel=office');
  const found = list.body.items.find((i) => i.id === sent.body.item.id);
  assert.equal(found.text, 'Lunch at 1?\nhttps://example.com/menu');

  assert.equal((await bob.boot()).channels.office.unread >= 1, true);
  assert.equal((await alice.boot()).channels.office.unread, 0, 'your own items are never unread');

  const read = await bob.call('POST', '/api/read', { json: { channel: 'office', seq: found.seq } });
  assert.equal(read.body.unread, 0);
  assert.equal((await bob.boot()).channels.office.unread, 0);
});

test('items shared before a device first appeared are not unread for it', async () => {
  const alice = await newClient();
  await alice.call('POST', '/api/items', { json: { channel: 'office', text: 'old news', expiresIn: '1d' } });
  const late = await newClient();
  assert.equal((await late.boot()).channels.office.unread, 0);
});

test('empty text and unknown expiry options are rejected', async () => {
  const client = await newClient();
  const empty = await client.call('POST', '/api/items', { json: { channel: 'office', text: '  ', expiresIn: '1d' } });
  assert.equal(empty.status, 400);
  const badExpiry = await client.call('POST', '/api/items', { json: { channel: 'office', text: 'x', expiresIn: 'toString' } });
  assert.equal(badExpiry.status, 400);
  const badChannel = await client.call('POST', '/api/items', { json: { channel: 'nowhere', text: 'x', expiresIn: '1d' } });
  assert.equal(badChannel.status, 400);
});

test('older items are fetched page by page', async () => {
  const alice = await newClient();
  const room = (await alice.call('POST', '/api/rooms', { json: { name: 'Paging room' } })).body.room;
  for (let n = 1; n <= 5; n++) {
    await alice.call('POST', '/api/items', { json: { channel: `room:${room.id}`, text: `note ${n}`, expiresIn: '1d' } });
  }
  const newest = await alice.call('GET', `/api/items?channel=room:${room.id}&limit=2`);
  assert.deepEqual(newest.body.items.map((i) => i.text), ['note 4', 'note 5']);
  assert.equal(newest.body.hasMore, true);
  const older = await alice.call('GET', `/api/items?channel=room:${room.id}&limit=10&before=${newest.body.items[0].seq}`);
  assert.deepEqual(older.body.items.map((i) => i.text), ['note 1', 'note 2', 'note 3']);
  assert.equal(older.body.hasMore, false);
});

// ------------------------------------------------------------------- files

test('a file can be uploaded, downloaded whole or in part, and deleted', async () => {
  const alice = await newClient();
  const bob = await newClient();
  const data = crypto.randomBytes(300_000);

  const done = await alice.upload('office', [{ name: 'report final.pdf', data }], { text: 'the report' });
  assert.equal(done.status, 201, JSON.stringify(done.body));
  const { item } = done.body;
  const [file] = item.files;
  assert.equal(item.text, 'the report');
  assert.equal(file.name, 'report final.pdf');
  assert.equal(file.size, data.length);
  assert.equal(file.preview, 'pdf');
  assert.ok(fileExists(file.id));

  const download = await bob.request('GET', `/api/files/${file.id}/report%20final.pdf?dl=1`);
  assert.equal(download.status, 200);
  assert.match(download.headers.get('content-disposition'), /^attachment; filename="report final.pdf"/);
  assert.equal(download.headers.get('x-content-type-options'), 'nosniff');
  assert.ok(Buffer.from(await download.arrayBuffer()).equals(data));

  const part = await bob.request('GET', `/api/files/${file.id}`, { headers: { range: 'bytes=100-199' } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), `bytes 100-199/${data.length}`);
  assert.ok(Buffer.from(await part.arrayBuffer()).equals(data.subarray(100, 200)));

  const notMine = await bob.call('DELETE', `/api/items/${item.id}`);
  assert.equal(notMine.status, 403);
  assert.ok(fileExists(file.id));

  const removed = await alice.call('DELETE', `/api/items/${item.id}`);
  assert.equal(removed.status, 200);
  await waitUntil(() => !fileExists(file.id));
  assert.equal((await bob.request('GET', `/api/files/${file.id}`)).status, 404);
});

test('uploaded web pages and scripts cannot run inside Pigeon', async () => {
  const alice = await newClient();
  const html = Buffer.from('<script>alert(document.cookie)</script>');
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  const done = await alice.upload('office', [
    { name: 'page.html', data: html },
    { name: 'picture.svg', data: svg },
    { name: 'tool.exe', data: Buffer.from('MZ') },
  ]);
  const [page, picture, tool] = done.body.item.files;

  const pageRes = await alice.request('GET', `/api/files/${page.id}`);
  assert.match(pageRes.headers.get('content-type'), /^text\/plain/);
  assert.match(pageRes.headers.get('content-security-policy'), /sandbox/);

  const svgRes = await alice.request('GET', `/api/files/${picture.id}`);
  assert.equal(svgRes.headers.get('content-type'), 'image/svg+xml');
  assert.match(svgRes.headers.get('content-security-policy'), /sandbox/);

  const exeRes = await alice.request('GET', `/api/files/${tool.id}`);
  assert.equal(exeRes.headers.get('content-type'), 'application/octet-stream');
  assert.match(exeRes.headers.get('content-disposition'), /^attachment/);
});

test('file names with other alphabets and odd paths are kept safe', async () => {
  const alice = await newClient();
  const done = await alice.upload('office', [
    { name: 'x', path: '../../etc/passwd', data: Buffer.from('a') },
    { name: 'रिपोर्ट.txt', data: Buffer.from('b') },
    { name: 'a.txt', path: 'docs/a.txt', data: Buffer.from('c') },
    { name: 'a.txt', path: 'docs/A.txt', data: Buffer.from('d') },
    { name: 'C:\\Users\\me\\notes?.txt', data: Buffer.from('e') },
  ]);
  assert.equal(done.status, 201, JSON.stringify(done.body));
  const paths = done.body.item.files.map((f) => f.path);
  assert.deepEqual(paths, ['etc/passwd', 'रिपोर्ट.txt', 'docs/a.txt', 'docs/A (2).txt', 'C_/Users/me/notes_.txt']);

  const res = await alice.request('GET', `/api/files/${done.body.item.files[1].id}?dl=1`);
  assert.match(res.headers.get('content-disposition'), /filename\*=UTF-8''%E0%A4%B0/);
});

test('files over the size limit are refused before anything is sent', async () => {
  const alice = await newClient();
  const res = await alice.call('POST', '/api/uploads', {
    json: { channel: 'office', expiresIn: '1d', files: [{ name: 'huge.bin', size: 5 * 1024 * 1024 }] },
  });
  assert.equal(res.status, 413);
  assert.match(res.body.error, /huge\.bin.*1 MB limit/);
});

test('a file that does not match its announced size is refused', async () => {
  const alice = await newClient();
  const start = await alice.call('POST', '/api/uploads', {
    json: { channel: 'office', expiresIn: '1d', files: [{ name: 'a.bin', size: 10 }] },
  });
  const { uploadId } = start.body;
  const wrong = await alice.call('PUT', `/api/uploads/${uploadId}/files/0`, { body: Buffer.alloc(50) });
  assert.equal(wrong.status, 400);

  const early = await alice.call('POST', `/api/uploads/${uploadId}/commit`);
  assert.equal(early.status, 409, 'cannot commit before every file has arrived');

  const right = await alice.call('PUT', `/api/uploads/${uploadId}/files/0`, { body: Buffer.alloc(10) });
  assert.equal(right.status, 200);
  const twice = await alice.call('PUT', `/api/uploads/${uploadId}/files/0`, { body: Buffer.alloc(10) });
  assert.equal(twice.status, 409);
  assert.equal((await alice.call('POST', `/api/uploads/${uploadId}/commit`)).status, 201);
});

test("nobody can add files to someone else's upload, and a cancelled upload is cleaned up", async () => {
  const alice = await newClient();
  const mallory = await newClient();
  const start = await alice.call('POST', '/api/uploads', {
    json: { channel: 'office', expiresIn: '1d', files: [{ name: 'a.bin', size: 4 }] },
  });
  const { uploadId } = start.body;
  const intrude = await mallory.call('PUT', `/api/uploads/${uploadId}/files/0`, { body: Buffer.alloc(4) });
  assert.equal(intrude.status, 404);

  assert.ok(fs.existsSync(path.join(dataDir, 'tmp', uploadId)));
  await alice.call('DELETE', `/api/uploads/${uploadId}`);
  assert.equal(fs.existsSync(path.join(dataDir, 'tmp', uploadId)), false);
  assert.equal((await alice.call('POST', `/api/uploads/${uploadId}/commit`)).status, 404);
});

test('several files download together as a zip that keeps the folder layout', async () => {
  const alice = await newClient();
  const one = crypto.randomBytes(2000);
  const two = Buffer.from('hello from a sub-folder');
  const done = await alice.upload('office', [
    { name: 'one.bin', path: 'project/one.bin', data: one },
    { name: 'two.txt', path: 'project/notes/two.txt', data: two },
  ]);
  const res = await alice.request('GET', `/api/items/${done.body.item.id}/zip`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition'), /filename="project\.zip"/);
  const zip = Buffer.from(await res.arrayBuffer());
  assert.equal(Number(res.headers.get('content-length')), zip.length, 'size is announced up front');
  assert.equal(zip.readUInt32LE(0), 0x04034b50, 'starts like a zip file');
  // Files are stored uncompressed, so their names and bytes appear as they are.
  assert.ok(zip.includes(Buffer.from('project/one.bin')));
  assert.ok(zip.includes(Buffer.from('project/notes/two.txt')));
  assert.ok(zip.includes(one));
  assert.ok(zip.includes(two));
});

test('an empty file can be shared', async () => {
  const alice = await newClient();
  const done = await alice.upload('office', [{ name: 'empty.txt', data: Buffer.alloc(0) }]);
  assert.equal(done.status, 201, JSON.stringify(done.body));
  const res = await alice.request('GET', `/api/files/${done.body.item.files[0].id}`);
  assert.equal(res.status, 200);
  assert.equal((await res.arrayBuffer()).byteLength, 0);
});

test('an upload that is cut off part-way leaves nothing behind and can be retried', async () => {
  const alice = await newClient();
  const size = 600_000;
  const start = await alice.call('POST', '/api/uploads', {
    json: { channel: 'office', expiresIn: '1d', files: [{ name: 'cut.bin', size }] },
  });
  const { uploadId } = start.body;
  const { port } = new URL(base);

  // Send the headers and a third of the body, then drop the connection.
  await new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, method: 'PUT', path: `/api/uploads/${uploadId}/files/0`,
      headers: { cookie: alice.cookie, 'content-length': size },
    });
    req.on('error', () => resolve());
    req.write(Buffer.alloc(200_000), (err) => {
      if (err) return reject(err);
      setTimeout(() => req.destroy(), 50);
    });
  });
  const tmpDir = path.join(dataDir, 'tmp', uploadId);
  await waitUntil(() => fs.readdirSync(tmpDir).length === 0);

  const retry = await alice.call('PUT', `/api/uploads/${uploadId}/files/0`, { body: Buffer.alloc(size, 7) });
  assert.equal(retry.status, 200, 'the same file can be sent again');
  const done = await alice.call('POST', `/api/uploads/${uploadId}/commit`);
  assert.equal(done.status, 201);
  const file = await alice.request('GET', `/api/files/${done.body.item.files[0].id}`);
  assert.ok(Buffer.from(await file.arrayBuffer()).equals(Buffer.alloc(size, 7)));
});

test('a zip download that is cancelled does not hurt the server', async () => {
  const alice = await newClient();
  const done = await alice.upload('office', [
    { name: 'a.bin', data: crypto.randomBytes(900_000) },
    { name: 'b.bin', data: crypto.randomBytes(900_000) },
    { name: 'c.bin', data: crypto.randomBytes(900_000) },
  ]);
  const { port } = new URL(base);
  await new Promise((resolve) => {
    const req = http.get(
      { host: '127.0.0.1', port, path: `/api/items/${done.body.item.id}/zip`, headers: { cookie: alice.cookie } },
      (res) => res.once('data', () => {
        req.destroy(); // walk away after the first bytes
        resolve();
      }),
    );
  });
  await new Promise((resolve) => setTimeout(resolve, 200));
  const again = await alice.request('GET', `/api/items/${done.body.item.id}/zip`);
  assert.equal(again.status, 200);
  assert.equal((await again.arrayBuffer()).byteLength, Number(again.headers.get('content-length')));
});

test('asking for a part of a file beyond its end is refused cleanly', async () => {
  const alice = await newClient();
  const done = await alice.upload('office', [{ name: 'small.txt', data: Buffer.from('tiny') }]);
  const res = await alice.request('GET', `/api/files/${done.body.item.files[0].id}`, { headers: { range: 'bytes=100-200' } });
  assert.equal(res.status, 416);
});

// ------------------------------------------------------------ send to a person

test('files sent to one person stay private to the two of them', async () => {
  const alice = await newClient();
  const bob = await newClient();
  const eve = await newClient();
  const data = Buffer.from('salary sheet');

  const done = await alice.upload(`dm:${bob.me.id}`, [{ name: 'salaries.csv', data }]);
  assert.equal(done.status, 201);
  const { item } = done.body;
  assert.equal(item.channel, `dm:${bob.me.id}`, "the sender sees the receiver's id");

  const bobList = await bob.call('GET', `/api/items?channel=dm:${alice.me.id}`);
  assert.equal(bobList.body.items.length, 1);
  assert.equal(bobList.body.items[0].channel, `dm:${alice.me.id}`, "the receiver sees the sender's id");
  assert.equal((await bob.boot()).channels[`dm:${alice.me.id}`].unread, 1);

  const bobFile = await bob.request('GET', `/api/files/${item.files[0].id}`);
  assert.equal(await bobFile.text(), 'salary sheet');

  // Eve tries everything.
  const eveList = await eve.call('GET', `/api/items?channel=dm:${alice.me.id}`);
  assert.equal(eveList.body.items.length, 0, "Eve's own conversation with Alice is empty");
  assert.equal((await eve.request('GET', `/api/files/${item.files[0].id}`)).status, 404);
  assert.equal((await eve.request('GET', `/api/items/${item.id}/zip`)).status, 404);
  assert.equal((await eve.call('DELETE', `/api/items/${item.id}`)).status, 404);
  assert.equal(Object.keys((await eve.boot()).channels).some((key) => key.startsWith('dm:')), false);

  const self = await alice.call('POST', '/api/items', { json: { channel: `dm:${alice.me.id}`, text: 'x', expiresIn: '1d' } });
  assert.equal(self.status, 400);
});

// -------------------------------------------------------------- team rooms

test('a room with a PIN is closed until the right PIN is entered', async () => {
  const alice = await newClient();
  const bob = await newClient();

  const created = await alice.call('POST', '/api/rooms', { json: { name: 'Design Team', pin: '4821' } });
  assert.equal(created.status, 201);
  const room = created.body.room;
  assert.deepEqual({ locked: room.locked, joined: room.joined, mine: room.mine }, { locked: true, joined: true, mine: true });
  const channel = `room:${room.id}`;

  const done = await alice.upload(channel, [{ name: 'logo.png', data: Buffer.from('png bytes') }]);
  assert.equal(done.status, 201);
  const fileId = done.body.item.files[0].id;

  // Bob sees the room exists but nothing inside it.
  const bobView = (await bob.boot()).rooms.find((r) => r.id === room.id);
  assert.deepEqual({ locked: bobView.locked, joined: bobView.joined, mine: bobView.mine }, { locked: true, joined: false, mine: false });
  assert.equal((await bob.boot()).channels[channel], undefined);
  assert.equal((await bob.call('GET', `/api/items?channel=${channel}`)).status, 403);
  assert.equal((await bob.call('POST', '/api/items', { json: { channel, text: 'hi', expiresIn: '1d' } })).status, 403);
  assert.equal((await bob.request('GET', `/api/files/${fileId}`)).status, 404);
  assert.equal((await bob.call('POST', '/api/uploads', { json: { channel, expiresIn: '1d', files: [{ name: 'a', size: 1 }] } })).status, 403);

  const wrong = await bob.call('POST', `/api/rooms/${room.id}/join`, { json: { pin: '0000' } });
  assert.equal(wrong.status, 403);

  const joined = await bob.call('POST', `/api/rooms/${room.id}/join`, { json: { pin: '4821' } });
  assert.equal(joined.status, 200);
  assert.equal(joined.body.room.joined, true);
  assert.equal((await bob.call('GET', `/api/items?channel=${channel}`)).body.items.length, 1);
  assert.equal((await bob.request('GET', `/api/files/${fileId}`)).status, 200);
  assert.equal((await bob.boot()).channels[channel].unread, 0, 'what was there before joining is not unread');

  // The PIN itself is never sent to browsers or written to disk in the clear.
  await instance.store.flush();
  const db = fs.readFileSync(path.join(dataDir, 'db.json'), 'utf8');
  assert.equal(db.includes('"4821"'), false);
  assert.equal(JSON.stringify(await bob.boot()).includes('pinHash'), false);
});

test('PIN guessing is slowed down', async () => {
  const alice = await newClient();
  const eve = await newClient();
  const room = (await alice.call('POST', '/api/rooms', { json: { name: 'Finance', pin: '7391' } })).body.room;
  for (let n = 0; n < 5; n++) {
    assert.equal((await eve.call('POST', `/api/rooms/${room.id}/join`, { json: { pin: `000${n}` } })).status, 403);
  }
  const blocked = await eve.call('POST', `/api/rooms/${room.id}/join`, { json: { pin: '7391' } });
  assert.equal(blocked.status, 429, 'even the right PIN is refused while blocked');
});

test('room rules: unique names, sensible PINs, only the creator deletes', async () => {
  const alice = await newClient();
  const bob = await newClient();
  const room = (await alice.call('POST', '/api/rooms', { json: { name: 'Engineering' } })).body.room;
  assert.equal(room.locked, false);

  assert.equal((await bob.call('POST', '/api/rooms', { json: { name: 'engineering' } })).status, 409);
  assert.equal((await bob.call('POST', '/api/rooms', { json: { name: 'Short pin', pin: '12' } })).status, 400);
  assert.equal((await bob.call('POST', '/api/rooms', { json: { name: '' } })).status, 400);

  // An open room needs no PIN.
  const done = await bob.upload(`room:${room.id}`, [{ name: 'build.log', data: Buffer.from('ok') }]);
  assert.equal(done.status, 201);
  const fileId = done.body.item.files[0].id;

  assert.equal((await bob.call('DELETE', `/api/rooms/${room.id}`)).status, 403);
  assert.equal((await alice.call('DELETE', `/api/rooms/${room.id}`)).status, 200);
  assert.equal((await bob.call('GET', `/api/items?channel=room:${room.id}`)).status, 404);
  await waitUntil(() => !fileExists(fileId));
});

// ------------------------------------------------------------------ expiry

test('expired items and their files are removed by the clean-up', async () => {
  const alice = await newClient();
  const short = await alice.upload('office', [{ name: 'soon.txt', data: Buffer.from('bye') }], { expiresIn: '1h' });
  const keep = await alice.upload('office', [{ name: 'keep.txt', data: Buffer.from('stay') }], { expiresIn: 'forever' });
  assert.equal(keep.body.item.expiresAt, null);
  const shortFile = short.body.item.files[0].id;
  const keepFile = keep.body.item.files[0].id;

  instance.sweep(Date.now() + 30 * 60 * 1000);
  assert.ok(instance.store.items.has(short.body.item.id), 'still there after 30 minutes');

  instance.sweep(Date.now() + 61 * 60 * 1000);
  assert.equal(instance.store.items.has(short.body.item.id), false);
  await waitUntil(() => !fileExists(shortFile));
  assert.ok(fileExists(keepFile));
  assert.ok(instance.store.items.has(keep.body.item.id));
});

// ------------------------------------------------------------- live updates

test('live updates reach the right people only', async () => {
  const alice = await newClient();
  const bob = await newClient();
  const eve = await newClient();
  await Promise.all([alice.connect(), bob.connect(), eve.connect()]);

  // Coming online is announced.
  const seen = await alice.waitFor((e) => e.type === 'device' && e.device.id === bob.me.id);
  assert.equal(seen.device.online, true);
  assert.ok((await alice.boot()).devices.some((d) => d.id === bob.me.id && d.online));

  // A private item goes to both ends, each with their own view of the channel.
  const sent = await alice.call('POST', '/api/items', { json: { channel: `dm:${bob.me.id}`, text: 'just for you', expiresIn: '1d' } });
  const atBob = await bob.waitFor((e) => e.type === 'item' && e.item.id === sent.body.item.id);
  assert.equal(atBob.item.channel, `dm:${alice.me.id}`);
  const atAlice = await alice.waitFor((e) => e.type === 'item' && e.item.id === sent.body.item.id);
  assert.equal(atAlice.item.channel, `dm:${bob.me.id}`);

  // A locked room's items go to members only; the room itself is listed for all.
  const room = (await alice.call('POST', '/api/rooms', { json: { name: 'Live room', pin: '9999' } })).body.room;
  const roomAtEve = await eve.waitFor((e) => e.type === 'room' && e.room.id === room.id);
  assert.equal(roomAtEve.room.joined, false);
  await bob.call('POST', `/api/rooms/${room.id}/join`, { json: { pin: '9999' } });
  const inRoom = await alice.call('POST', '/api/items', { json: { channel: `room:${room.id}`, text: 'members only', expiresIn: '1d' } });
  await bob.waitFor((e) => e.type === 'item' && e.item.id === inRoom.body.item.id);

  // An office item reaches everyone; by then Eve must not have seen the other two.
  const open = await alice.call('POST', '/api/items', { json: { channel: 'office', text: 'for all', expiresIn: '1d' } });
  await eve.waitFor((e) => e.type === 'item' && e.item.id === open.body.item.id);
  const leaked = eve.events.filter((e) => e.type === 'item' && e.item.id !== open.body.item.id);
  assert.deepEqual(leaked, []);

  // Deleting is announced, and so is a rename.
  await alice.call('DELETE', `/api/items/${open.body.item.id}`);
  await eve.waitFor((e) => e.type === 'item-removed' && e.id === open.body.item.id);
  await bob.call('PATCH', '/api/me', { json: { name: 'Bob B' } });
  await eve.waitFor((e) => e.type === 'device' && e.device.name === 'Bob B');

  // Deleting the room is announced to everyone.
  await alice.call('DELETE', `/api/rooms/${room.id}`);
  await eve.waitFor((e) => e.type === 'room-removed' && e.id === room.id);

  for (const client of [alice, bob, eve]) client.ws.close();
});

test('a new live connection starts with a snapshot, so nothing is missed in between', async () => {
  const alice = await newClient();
  const bob = await newClient();
  await alice.connect();
  const room = (await alice.call('POST', '/api/rooms', { json: { name: 'Hello room', pin: '2468' } })).body.room;
  await alice.call('POST', '/api/items', { json: { channel: `dm:${bob.me.id}`, text: 'waiting for you', expiresIn: '1d' } });

  await bob.connect();
  const hello = await bob.waitFor((e) => e.type === 'hello');
  assert.equal(bob.events[0].type, 'hello', 'it is the very first message');
  assert.equal(hello.me.id, bob.me.id);
  assert.ok(hello.devices.some((d) => d.id === alice.me.id && d.online), 'Alice is already shown online');
  assert.ok(hello.devices.some((d) => d.id === bob.me.id && d.online));
  assert.deepEqual(hello.rooms.find((r) => r.id === room.id).joined, false);
  assert.equal(hello.channels[`dm:${alice.me.id}`].unread, 1);
  assert.equal(hello.channels[`room:${room.id}`], undefined, 'nothing about a locked room leaks');
  assert.equal(JSON.stringify(hello).includes('tokenHash'), false);
  for (const client of [alice, bob]) client.ws.close();
});

test('the page can check the live connection with a ping', async () => {
  const client = await newClient();
  await client.connect();
  const pong = new Promise((resolve) => client.ws.once('message', (data) => resolve(data.toString())));
  client.ws.send('ping');
  assert.equal(await pong, 'pong');
  client.ws.close();
});

test('each receiver is told their own unread count with a new item', async () => {
  const alice = await newClient();
  const bob = await newClient();
  await bob.connect();
  const before = (await bob.boot()).channels.office?.unread ?? 0;
  const sent = await alice.call('POST', '/api/items', { json: { channel: 'office', text: 'count me', expiresIn: '1d' } });
  const event = await bob.waitFor((e) => e.type === 'item' && e.item.id === sent.body.item.id);
  assert.equal(event.unread, before + 1);
  await alice.call('DELETE', `/api/items/${sent.body.item.id}`);
  const gone = await bob.waitFor((e) => e.type === 'item-removed' && e.id === sent.body.item.id);
  assert.equal(gone.unread, before);
  bob.ws.close();
});

test('the live connection refuses strangers and other websites', async () => {
  const attempt = (headers) =>
    new Promise((resolve) => {
      const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers });
      ws.once('open', () => {
        ws.close();
        resolve('open');
      });
      ws.once('unexpected-response', (_req, res) => resolve(res.statusCode));
      ws.once('error', () => resolve('error'));
    });
  assert.equal(await attempt({}), 401);
  const client = await newClient();
  assert.equal(await attempt({ cookie: client.cookie, origin: 'http://evil.example' }), 403);
  assert.equal(await attempt({ cookie: client.cookie }), 'open');
});

// -------------------------------------------------------------------- misc

test('the QR code endpoint returns an SVG for web addresses only', async () => {
  const client = await newClient();
  const ok = await client.request('GET', `/api/qr.svg?u=${encodeURIComponent('http://192.168.1.10:8080')}`);
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get('content-type'), /image\/svg\+xml/);
  assert.match(await ok.text(), /<svg/);
  const bad = await client.request('GET', `/api/qr.svg?u=${encodeURIComponent('javascript:alert(1)')}`);
  assert.equal(bad.status, 400);
});

test('the admin tools need the token from the data folder', async () => {
  const noToken = await fetch(`${base}/api/admin/usage`);
  assert.equal(noToken.status, 404);
  const wrong = await fetch(`${base}/api/admin/usage`, { headers: { 'x-admin-token': 'guess' } });
  assert.equal(wrong.status, 404);

  const token = fs.readFileSync(path.join(dataDir, 'admin-token'), 'utf8');
  const headers = { 'x-admin-token': token };
  const usage = await (await fetch(`${base}/api/admin/usage`, { headers })).json();
  assert.equal(usage.dataDir, dataDir);
  assert.equal(typeof usage.bytes, 'number');

  const alice = await newClient();
  const done = await alice.upload('office', [{ name: 'admin-target.txt', data: Buffer.from('x') }]);
  const list = await (await fetch(`${base}/api/admin/items`, { headers })).json();
  assert.ok(list.items.some((i) => i.id === done.body.item.id && i.label === 'admin-target.txt'));
  const removed = await fetch(`${base}/api/admin/items/${done.body.item.id}`, { method: 'DELETE', headers });
  assert.equal(removed.status, 200);
  assert.equal(instance.store.items.has(done.body.item.id), false);
});

test('the admin can list people and remove one, with their private files', async () => {
  const headers = { 'x-admin-token': fs.readFileSync(path.join(dataDir, 'admin-token'), 'utf8') };
  assert.equal((await fetch(`${base}/api/admin/people`)).status, 404, 'hidden without the token');

  const [keeper, duplicate] = [await newClient(), await newClient()];
  const sent = await duplicate.upload(`dm:${keeper.me.id}`, [{ name: 'old.txt', data: Buffer.from('old') }]);
  const fileId = sent.body.item.files[0].id;
  const board = await duplicate.upload('office', [{ name: 'stays.txt', data: Buffer.from('stays') }]);
  assert.ok(fileExists(fileId));

  const { people } = await (await fetch(`${base}/api/admin/people`, { headers })).json();
  assert.ok(people.some((p) => p.id === duplicate.me.id && p.name === duplicate.me.name && p.online === false));

  const gone = await fetch(`${base}/api/admin/people/${duplicate.me.id}`, { method: 'DELETE', headers });
  assert.equal(gone.status, 200);
  assert.equal(instance.store.devices.has(duplicate.me.id), false);
  await waitUntil(() => !fileExists(fileId));
  assert.ok(instance.store.items.has(board.body.item.id), 'what they put on the office board stays');
  const removedId = duplicate.me.id;
  assert.ok(!(await keeper.boot()).devices.some((d) => d.id === removedId));
  const oldId = duplicate.me.id;
  assert.notEqual((await duplicate.boot()).me.id, oldId, 'their browser comes back as a new person');

  const again = await fetch(`${base}/api/admin/people/${oldId}`, { method: 'DELETE', headers });
  assert.equal(again.status, 404);
});

test('the admin list shows who uses the desktop app, and its version', async () => {
  const headers = { 'x-admin-token': fs.readFileSync(path.join(dataDir, 'admin-token'), 'utf8') };
  const APP_UA =
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Pigeon/1.0.2 Chrome/140.0.7339.249 Electron/45.8.2 Safari/537.36';
  const BROWSER_UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
  const boot = async (client, ua) => {
    const { status, body } = await client.call('POST', '/api/bootstrap', { headers: { 'user-agent': ua } });
    assert.equal(status, 200);
    client.me = body.me;
  };
  const [app, browser] = [new Client(), new Client()];
  await boot(app, APP_UA);
  await boot(browser, BROWSER_UA);
  const list = async () => (await (await fetch(`${base}/api/admin/people`, { headers })).json()).people;
  let people = await list();
  const find = (client) => people.find((p) => p.id === client.me.id);
  assert.deepEqual([find(app).app, find(app).appVersion], ['desktop', '1.0.2']);
  assert.deepEqual([find(browser).app, find(browser).appVersion], ['browser', null]);

  // An updated app reports its new version the next time it opens Pigeon.
  await boot(app, APP_UA.replace('Pigeon/1.0.2', 'Pigeon/1.1.0'));
  people = await list();
  assert.equal(find(app).appVersion, '1.1.0');
  assert.equal(instance.store.devices.get(app.me.id).app, 'desktop', 'kept with the device');

  // Another Electron app is not Pigeon's.
  const other = new Client();
  await boot(other, APP_UA.replace('Pigeon/1.0.2 ', 'Slack/4.41.0 '));
  people = await list();
  assert.equal(find(other).app, 'browser');
});

test('the page is served with a policy that blocks outside content', async () => {
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal((await fetch(`${base}/api/nope`)).status, 404);
});

test('devices that stay away for two months are forgotten, with their private files', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-prune-'));
  const savedBase = base;
  const server = createApp({ port: 0, host: '127.0.0.1', dataDir: dir, minFreeDiskMB: 0 });
  try {
    base = `http://127.0.0.1:${await server.listen()}`;
    const alice = await newClient();
    const bob = await newClient();
    await alice.connect(); // Alice stays online throughout
    // Bob has used the page before but is away now. (Set directly: a real
    // disconnect keeps him "online" for a few seconds of grace.)
    server.store.devices.get(bob.me.id).seen = true;
    const done = await alice.upload(`dm:${bob.me.id}`, [{ name: 'for-bob.txt', data: Buffer.from('hi') }], { expiresIn: 'forever' });
    const fileId = done.body.item.files[0].id;
    const never = new Client();
    await never.boot(); // registered, but the page never connected

    server.sweep(Date.now() + 2 * 24 * 3600 * 1000);
    assert.equal(server.store.devices.has(never.me.id), false, 'a registration that never opened the page goes after a day');
    assert.ok(server.store.devices.has(bob.me.id), 'two days away is fine');

    server.sweep(Date.now() + 61 * 24 * 3600 * 1000);
    assert.equal(server.store.devices.has(bob.me.id), false);
    assert.ok(server.store.devices.has(alice.me.id), 'someone online is never forgotten');
    assert.equal(server.store.items.has(done.body.item.id), false, 'the private conversation goes with them');
    await waitUntil(() => !fs.existsSync(path.join(dir, 'files', fileId)));
    await alice.waitFor((e) => e.type === 'device-removed' && e.id === bob.me.id);
    alice.ws.close();
  } finally {
    await server.close();
    base = savedBase;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('uploads are refused when the disk is nearly full', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-full-'));
  const savedBase = base;
  // Asking for more free space than any disk has makes every disk "nearly full".
  const server = createApp({ port: 0, host: '127.0.0.1', dataDir: dir, minFreeDiskMB: 1e12 });
  try {
    base = `http://127.0.0.1:${await server.listen()}`;
    const alice = await newClient();
    const res = await alice.call('POST', '/api/uploads', {
      json: { channel: 'office', expiresIn: '1d', files: [{ name: 'a.bin', size: 10 }] },
    });
    assert.equal(res.status, 507);
    assert.match(res.body.error, /out of disk space/);
    const note = await alice.call('POST', '/api/items', { json: { channel: 'office', text: 'notes still work', expiresIn: '1d' } });
    assert.equal(note.status, 201);
  } finally {
    await server.close();
    base = savedBase;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('everything survives a restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-restart-'));
  const options = { port: 0, host: '127.0.0.1', dataDir: dir, minFreeDiskMB: 0 };
  const savedBase = base;
  try {
    let server = createApp(options);
    base = `http://127.0.0.1:${await server.listen()}`;
    const alice = await newClient();
    const room = (await alice.call('POST', '/api/rooms', { json: { name: 'Kept', pin: '1234' } })).body.room;
    const done = await alice.upload(`room:${room.id}`, [{ name: 'kept.txt', data: Buffer.from('still here') }], { expiresIn: 'forever' });
    const fileId = done.body.item.files[0].id;
    // A stray file with no item, as a crash might leave behind.
    fs.writeFileSync(path.join(dir, 'files', 'stray'), 'x');
    await server.close();

    server = createApp(options);
    base = `http://127.0.0.1:${await server.listen()}`;
    const again = await alice.boot();
    assert.equal(again.me.id, alice.me.id, 'the same cookie is the same person');
    assert.ok(again.rooms.some((r) => r.id === room.id && r.joined));
    const file = await alice.request('GET', `/api/files/${fileId}`);
    assert.equal(await file.text(), 'still here');
    assert.equal(fs.existsSync(path.join(dir, 'files', 'stray')), false, 'stray files are cleaned up');
    await server.close();
  } finally {
    base = savedBase;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
