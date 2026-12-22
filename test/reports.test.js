// Stage 4 of the order tracker: spending, spreadsheets, and product details from links.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { startServer, adminHeaders } from './helpers.js';
import { isPublicAddress, extractPreview, sniffImage, safeLookup } from '../server/preview.js';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

let shop; // a pretend shop website on this machine
let shopBase;
let server; // Pigeon that may read pages on this machine (tests only)
let strict; // Pigeon with the normal rule: private addresses are refused
let admin;
let approver;
let requester;
let approverId;

async function tool(target, method, route, body) {
  const res = await fetch(`${target.base}/api/admin${route}`, {
    method,
    headers: { ...adminHeaders(target.dataDir), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return res.json();
}

function startShop() {
  const page = (title) =>
    `<!doctype html><html><head><title>Fallback title</title>
     <meta property="og:title" content="${title}">
     <meta property="og:image" content="/picture.png"></head><body>Hello</body></html>`;
  return new Promise((resolve) => {
    const s = http.createServer((req, res) => {
      if (req.url === '/product') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(page('Bosch HSS drill bits &amp; case'));
      }
      if (req.url === '/moved') {
        res.writeHead(302, { location: '/product' });
        return res.end();
      }
      if (req.url === '/packed') {
        res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' });
        return res.end(zlib.gzipSync(page('Packed product')));
      }
      if (req.url === '/svg-picture') {
        res.writeHead(200, { 'content-type': 'text/html' });
        return res.end('<meta property="og:title" content="Has a fake picture"><meta property="og:image" content="/fake.png">');
      }
      if (req.url === '/picture.png') {
        res.writeHead(200, { 'content-type': 'image/png' });
        return res.end(PNG);
      }
      if (req.url === '/fake.png') {
        // Claims to be a picture but is a script-carrying SVG: must never be kept.
        res.writeHead(200, { 'content-type': 'image/png' });
        return res.end('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
      }
      if (req.url === '/file.zip') {
        res.writeHead(200, { 'content-type': 'application/zip' });
        return res.end('PK');
      }
      res.writeHead(404);
      res.end();
    });
    s.listen(0, '127.0.0.1', () => resolve(s));
  });
}

before(async () => {
  shop = await startShop();
  shopBase = `http://127.0.0.1:${shop.address().port}`;
  server = await startServer({ allowPrivateLinks: true });
  strict = await startServer();

  const first = await tool(server, 'POST', '/staff', { name: 'Meera', admin: true });
  admin = await server.newClient();
  await admin.ok('POST', '/api/staff/signin', { staffId: first.member.id, pin: first.pin });
  const { member } = await admin.ok('POST', '/api/staff', { name: 'Ravi', approver: true, pin: '246810' });
  approverId = member.id;
  approver = await server.newClient();
  await approver.ok('POST', '/api/staff/signin', { staffId: member.id, pin: '246810' });
  requester = await server.newClient('Asha');
});

after(async () => {
  await server.close();
  await strict.close();
  shop.close();
  fs.rmSync(server.dataDir, { recursive: true, force: true });
  fs.rmSync(strict.dataDir, { recursive: true, force: true });
});

// ------------------------------------------------------------ link preview

test('addresses inside a network are recognised, in every spelling', () => {
  for (const address of [
    '127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.100', '169.254.169.254',
    '100.64.0.1', '0.0.0.0', '224.0.0.251', '255.255.255.255', '::1', '::', 'fe80::1', 'fd00::5',
    '::ffff:127.0.0.1', '::ffff:192.168.1.1', '64:ff9b::7f00:1', '2002:7f00:1::1', 'not an address',
  ]) {
    assert.equal(isPublicAddress(address), false, address);
  }
  for (const address of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '2606:4700:4700::1111']) {
    assert.equal(isPublicAddress(address), true, address);
  }
});

test('a name that points inside the network is refused at lookup', async () => {
  const err = await new Promise((resolve) => safeLookup('localhost', {}, (e) => resolve(e)));
  assert.equal(err?.code, 'EPRIVATE');
});

test('the normal server refuses to read pages inside the network', async () => {
  const someone = await strict.newClient('Someone');
  for (const url of [
    `${shopBase}/product`,
    `http://localhost:${shop.address().port}/product`,
    `http://[::1]:${shop.address().port}/product`,
    'http://169.254.169.254/latest/meta-data/',
    'http://0x7f.1/', // 127.0.0.1 written another way
  ]) {
    const result = await someone.ok('POST', '/api/link-preview', { url });
    assert.equal(result.title, null, url);
    assert.match(result.problem, /private network/, url);
  }
  const notWeb = await someone.ok('POST', '/api/link-preview', { url: 'file:///etc/passwd' });
  assert.match(notWeb.problem, /Only web links/);
});

test('names and pictures are read from pages, following redirects and compression', async () => {
  const direct = await requester.ok('POST', '/api/link-preview', { url: `${shopBase}/product` });
  assert.equal(direct.title, 'Bosch HSS drill bits & case');
  assert.match(direct.image, /^[a-f0-9]{32}\.png$/);
  const picture = await requester.request('GET', `/api/link-preview/${direct.image}`);
  assert.equal(picture.status, 200);
  assert.equal(picture.headers.get('content-type'), 'image/png');
  assert.equal(picture.headers.get('x-content-type-options'), 'nosniff');

  assert.equal((await requester.ok('POST', '/api/link-preview', { url: `${shopBase}/moved` })).title, 'Bosch HSS drill bits & case');
  assert.equal((await requester.ok('POST', '/api/link-preview', { url: `${shopBase}/packed` })).title, 'Packed product');

  const fake = await requester.ok('POST', '/api/link-preview', { url: `${shopBase}/svg-picture` });
  assert.equal(fake.title, 'Has a fake picture');
  assert.equal(fake.image, null, 'something that is not really a picture is never kept');

  const zip = await requester.ok('POST', '/api/link-preview', { url: `${shopBase}/file.zip` });
  assert.match(zip.problem, /not a web page/);
  const missing = await requester.ok('POST', '/api/link-preview', { url: `${shopBase}/nothing` });
  assert.match(missing.problem, /error 404/);
  assert.equal((await requester.call('GET', '/api/link-preview/../../db.json')).status, 404);
});

test('page details: the shop name is dropped from titles, and pictures are checked by their bytes', () => {
  const at = new URL('https://www.exampletools.com/p/1');
  const read = (head) => extractPreview(`<html><head>${head}</head></html>`, at);
  assert.equal(read('<title>Drill bits | ExampleTools</title>').title, 'Drill bits');
  assert.equal(read('<title>Drill bits : ExampleTools.com: Industrial</title>').title, 'Drill bits');
  assert.equal(read('<title>ExampleTools: 3-mm drill bits</title>').title, '3-mm drill bits');
  assert.equal(
    read('<script type="application/ld+json">{"@graph":[{"@type":"Product","name":"Gasket &amp; seal","image":["/g.jpg"]}]}</script>').title,
    'Gasket & seal',
  );
  assert.equal(read('<meta name="twitter:image" content="/a.jpg">').imageUrl.href, 'https://www.exampletools.com/a.jpg');
  assert.equal(read('<meta property="og:image" content="javascript:alert(1)">').imageUrl, null);

  assert.equal(sniffImage(PNG), 'png');
  assert.equal(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'jpg');
  assert.equal(sniffImage(Buffer.from('GIF89a....')), 'gif');
  assert.equal(sniffImage(Buffer.from('RIFF\0\0\0\0WEBPVP8 ')), 'webp');
  assert.equal(sniffImage(Buffer.from('<svg></svg>')), null);
});

test('a request keeps its picture, shown only to its people, and can lose it again', async () => {
  const { image } = await requester.ok('POST', '/api/link-preview', { url: `${shopBase}/product` });
  const body = {
    kind: 'online',
    title: 'Bosch HSS drill bits',
    link: `${shopBase}/product`,
    quantity: 1,
    department: 'Maintenance',
    approverId,
    imageToken: image,
  };
  assert.equal((await requester.call('POST', '/api/requests', { ...body, imageToken: 'f'.repeat(32) + '.png' })).status, 400);
  const { request } = await requester.ok('POST', '/api/requests', body);
  assert.match(request.image, new RegExp(`^/api/requests/${request.id}/image\\?v=[a-f0-9]{8}$`));

  const shown = await requester.request('GET', request.image);
  assert.equal(shown.status, 200);
  assert.deepEqual(Buffer.from(await shown.arrayBuffer()), PNG);
  const stranger = await server.newClient('Nosy');
  assert.equal((await stranger.request('GET', request.image)).status, 404);

  const { request: edited } = await requester.ok('PATCH', `/api/requests/${request.id}`, { ...body, imageToken: undefined, removeImage: true });
  assert.equal(edited.image, null);
  assert.equal(fs.readdirSync(path.join(server.dataDir, 'request-images')).filter((f) => f.startsWith(request.id)).length, 0);
  const { history } = await requester.ok('GET', `/api/requests/${request.id}`);
  assert.ok(history.some((e) => e.changes.some((c) => c.field === 'Picture' && c.to === null)));
});

// ------------------------------------------------------- spending and CSV

async function bought(title, { department, price, kind = 'online', vendor = 'Example Tools', estPrice } = {}) {
  const body = {
    kind,
    title,
    link: kind === 'online' ? 'https://shop.example.com/x' : '',
    quantity: 1,
    department,
    approverId,
    ...(estPrice ? { estPrice: String(estPrice) } : {}),
  };
  const { request } = await requester.ok('POST', '/api/requests', body);
  await approver.ok('POST', `/api/requests/${request.id}/steps/approve`, {});
  const order = kind === 'online' ? { vendor, price: String(price) } : { shop: vendor, price: String(price) };
  await admin.ok('POST', `/api/requests/${request.id}/steps/order`, order);
  return request;
}

test('spending is totalled by department, month and shop, for admins only', async () => {
  await bought('Torque wrench', { department: 'Maintenance', price: 4200, estPrice: 4500 });
  await bought('Gloves', { department: 'production', price: 300, kind: 'market', vendor: 'Lakshmi Hardware', estPrice: 250 });
  await bought('Safety shoes', { department: 'Production', price: 1500 });
  const cancelled = await bought('Wrong cable', { department: 'IT', price: 999 });
  await admin.ok('POST', `/api/requests/${cancelled.id}/steps/cancel`, { note: 'Returned.' });
  const unpaid = (await requester.ok('POST', '/api/requests', {
    kind: 'online', title: 'Not bought yet', link: 'https://shop.example.com/y', quantity: 1, department: 'IT', approverId,
  })).request;
  await approver.ok('POST', `/api/requests/${unpaid.id}/steps/approve`, {});

  assert.equal((await requester.call('GET', '/api/reports/spending')).status, 403);
  assert.equal((await approver.call('GET', '/api/reports/spending')).status, 403);

  const report = await admin.ok('GET', '/api/reports/spending');
  assert.equal(report.count, 3, 'cancelled and unbought requests are left out');
  assert.equal(report.spent, 6000);
  assert.equal(report.average, 2000);
  assert.deepEqual(report.byDepartment.map((d) => [d.name, d.spent, d.count]), [['Maintenance', 4200, 1], ['production', 1800, 2]]);
  assert.deepEqual(report.byVendor.map((v) => v.name), ['Example Tools', 'Lakshmi Hardware']);
  assert.deepEqual(report.byKind, { online: 5700, market: 300 });
  assert.deepEqual(report.estimates, { count: 2, estimated: 4750, paid: 4500 });
  const month = new Date();
  assert.deepEqual(report.byMonth, [
    { month: `${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, '0')}`, spent: 6000, count: 3 },
  ]);

  const nextYear = `${month.getFullYear() + 1}-01-01`;
  assert.equal((await admin.ok('GET', `/api/reports/spending?from=${nextYear}`)).count, 0);
  const today = new Date().toLocaleDateString('en-CA');
  assert.equal((await admin.ok('GET', `/api/reports/spending?from=${today}&to=${today}`)).count, 3);
});

test('purchases, requests and the log download as spreadsheets that open safely', async () => {
  await bought('=HYPERLINK("http://evil.example","click")', { department: 'IT', price: 10 });

  assert.equal((await requester.call('GET', '/api/requests.csv')).status, 403);
  assert.equal((await requester.call('GET', '/api/log.csv')).status, 403);

  const res = await admin.request('GET', '/api/reports/purchases.csv');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^text\/csv/);
  assert.match(res.headers.get('content-disposition'), /^attachment; filename="pigeon-purchases-\d{4}-\d{2}-\d{2}\.csv"$/);
  const bytes = Buffer.from(await res.arrayBuffer());
  assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'starts with a byte-order mark for Excel');
  const lines = bytes.toString('utf8').slice(1).trim().split('\r\n');
  assert.ok(lines[0].startsWith('Number,Item,Bought,Status,Department'));
  assert.ok(lines.some((l) => l.includes('"\'=HYPERLINK(""http://evil.example"",""click"")"')), 'a formula is kept as text');
  assert.ok(!lines.some((l) => l.includes('Wrong cable')), 'cancelled purchases are not spending');

  const all = (await admin.call('GET', '/api/requests.csv')).body;
  assert.ok(all.includes('Wrong cable'), 'the full list has every approved request');
  assert.ok(all.includes('Not bought yet'));

  const log = (await admin.call('GET', '/api/log.csv')).body;
  const logLines = log.trim().split('\r\n'); // fetch drops the byte-order mark
  assert.equal(logLines[0], 'Number,When,Who,As,Device,What,Changes,Note,Hash');
  assert.ok(logLines.length > 10);
  assert.ok(logLines.some((l) => l.includes('Bought #') || l.includes('Ordered #')));
  assert.match(logLines[logLines.length - 1], /,[a-f0-9]{64}$/);
});
