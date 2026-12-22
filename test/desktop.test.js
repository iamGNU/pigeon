// What the desktop app relies on: recognising a Pigeon server, and installers served from it.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer } from './helpers.js';
import { listInstallers } from '../server/downloads.js';

let server;

before(async () => {
  server = await startServer();
  const dir = path.join(server.dataDir, 'downloads');
  fs.mkdirSync(dir, { recursive: true });
  for (const name of ['Pigeon-1.0.0-win-x64.exe', 'Pigeon-1.0.0-mac-arm64.dmg', 'Pigeon-1.0.0-linux-x86_64.AppImage', 'notes.txt']) {
    fs.writeFileSync(path.join(dir, name), `contents of ${name}`);
  }
  fs.writeFileSync(path.join(server.dataDir, 'secret.exe'), 'outside the folder');
});

after(async () => {
  await server.close();
  fs.rmSync(server.dataDir, { recursive: true, force: true });
});

test('the desktop app can tell a Pigeon server apart from any other page', async () => {
  const res = await fetch(`${server.base}/api/health`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.app, 'pigeon');
  assert.match(body.version, /^\d+\.\d+\.\d+/);
});

test('installers in data/downloads are listed and served, and nothing else', async () => {
  const someone = await server.newClient('Someone');
  const { files, releases } = await someone.ok('GET', '/api/desktop');
  assert.deepEqual(
    files.map((f) => [f.name, f.platform, f.arch]),
    [
      ['Pigeon-1.0.0-linux-x86_64.AppImage', 'linux', 'x64'],
      ['Pigeon-1.0.0-mac-arm64.dmg', 'mac', 'arm64'],
      ['Pigeon-1.0.0-win-x64.exe', 'windows', 'x64'],
    ],
  );
  assert.equal(releases, 'https://github.com/iamGNU/pigeon/releases/latest');

  const res = await fetch(`${server.base}/downloads/Pigeon-1.0.0-win-x64.exe`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition'), /^attachment; filename="Pigeon-1.0.0-win-x64.exe"/);
  assert.equal(await res.text(), 'contents of Pigeon-1.0.0-win-x64.exe');

  for (const route of ['/downloads/notes.txt', '/downloads/..%2Fsecret.exe', '/downloads/%2E%2E%2Fsecret.exe', '/downloads/missing.exe']) {
    assert.equal((await fetch(server.base + route)).status, 404, route);
  }
  assert.deepEqual(listInstallers(path.join(server.dataDir, 'nowhere')), []);
});

test('phones get a name and icons for the home screen', async () => {
  const res = await fetch(`${server.base}/manifest.webmanifest`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^application\/manifest\+json/);
  const manifest = await res.json();
  assert.equal(manifest.name, 'Pigeon');
  assert.equal(manifest.display, 'browser');
  for (const { src } of manifest.icons) {
    const icon = await fetch(server.base + src);
    assert.equal(icon.status, 200, src);
    assert.equal(icon.headers.get('content-type'), 'image/png');
  }
  const page = await (await fetch(`${server.base}/`)).text();
  assert.match(page, /rel="manifest"/);
  assert.match(page, /rel="apple-touch-icon" href="\/icons\/apple-touch-icon.png"/);
  assert.equal((await fetch(`${server.base}/icons/apple-touch-icon.png`)).status, 200);
});
