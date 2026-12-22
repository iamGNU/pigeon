// Command-line tool for whoever runs the server:  npm run admin -- <command>
// It talks to the running server on this machine and proves it is local by
// reading the admin token the server wrote into the data folder.
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from './config.js';
import { formatBytes } from './files.js';
import { verifyLogFile } from './auditlog.js';
import { INSTALLER } from './downloads.js';

const HELP = `
Pigeon admin tool. The server must be running.

  npm run admin -- usage              Show disk use and counts
  npm run admin -- list               List everything shared, largest first
  npm run admin -- delete <item id>   Delete one shared item and its files
  npm run admin -- purge <days>       Delete everything older than <days> days
  npm run admin -- rooms              List team rooms
  npm run admin -- delete-room <id>   Delete a room and everything in it
  npm run admin -- people             List everyone the server remembers, and whether
                                      they use the desktop app or a browser
  npm run admin -- delete-person <id> Forget a person and their private conversations

Order tracker:
  npm run admin -- staff                          List approvers and admins
  npm run admin -- add-staff "<name>" <roles>     Add someone; roles: admin, approver or both
                                                  (for example: add-staff "Meera" admin,approver)
                                                  Prints the new PIN to give them.
  npm run admin -- reset-pin <id>                 Give someone a new PIN (prints it)
  npm run admin -- remove-staff <id>              Remove someone's role
  npm run admin -- move-requests <from> <to>      Move requests from a lost device or person id
                                                  to another device id (see "people")
  npm run admin -- verify-log                     Check the change log was not edited by hand

Desktop app:
  npm run admin -- get-desktop                    Download the latest installers from GitHub, so
                                                  Pigeon offers them under "Get the desktop app"
`;

const config = loadConfig();
const [command, arg, arg2] = process.argv.slice(2);

if (!command || command === 'help' || command === '--help') {
  console.log(HELP);
  process.exit(0);
}

// Reads the file directly, so it works with the server stopped too.
if (command === 'verify-log') {
  const file = path.join(config.dataDir, 'orders-log.jsonl');
  const result = verifyLogFile(file);
  if (result.ok) {
    console.log(`The log is intact: ${result.entries} entries, none changed or removed.`);
    process.exit(0);
  }
  console.error(`The log was changed by hand: ${result.problem}`);
  console.error(`File: ${file}`);
  process.exit(2);
}

// Fetches the latest desktop installers into data/downloads. Needs internet, not the server.
if (command === 'get-desktop') {
  const repo = config.desktopRepo;
  if (!repo) {
    console.error('Set desktopRepo in config.json to the GitHub repository with the releases.');
    process.exit(1);
  }
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'pigeon-admin-tool' };
  let release;
  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, { headers });
    if (res.status === 404) {
      console.error(`No release found at https://github.com/${repo}/releases yet.`);
      process.exit(1);
    }
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
    release = await res.json();
  } catch (err) {
    console.error(`Could not reach GitHub: ${err.message}`);
    process.exit(1);
  }
  const assets = release.assets.filter((asset) => INSTALLER.test(asset.name));
  if (!assets.length) {
    console.error(`Release ${release.tag_name} has no installers.`);
    process.exit(1);
  }
  const dir = path.join(config.dataDir, 'downloads');
  fs.mkdirSync(dir, { recursive: true });
  console.log(`Release ${release.tag_name}:`);
  for (const asset of assets) {
    const target = path.join(dir, asset.name);
    if (fs.existsSync(target) && fs.statSync(target).size === asset.size) {
      console.log(`  ${asset.name}  already here`);
      continue;
    }
    process.stdout.write(`  ${asset.name}  ${(asset.size / 1048576).toFixed(0)} MB ... `);
    const res = await fetch(asset.browser_download_url, { headers: { 'User-Agent': headers['User-Agent'] } });
    if (!res.ok) {
      console.log(`failed (${res.status})`);
      continue;
    }
    const partial = `${target}.part`;
    fs.writeFileSync(partial, Buffer.from(await res.arrayBuffer()));
    fs.renameSync(partial, target);
    console.log('done');
  }
  // Older versions go, so people always get the newest.
  for (const name of fs.readdirSync(dir)) {
    if ((INSTALLER.test(name) && !assets.some((a) => a.name === name)) || name.endsWith('.part')) {
      fs.rmSync(path.join(dir, name), { force: true });
      console.log(`  removed the older ${name}`);
    }
  }
  console.log('People can now install it from Pigeon: their name at the bottom left, then Get the desktop app.');
  process.exit(0);
}

let token;
try {
  token = fs.readFileSync(path.join(config.dataDir, 'admin-token'), 'utf8').trim();
} catch {
  console.error(`No admin token found in ${config.dataDir}. Start the server first (npm start).`);
  process.exit(1);
}

async function call(method, route, body) {
  let res;
  try {
    res = await fetch(`http://127.0.0.1:${config.port}/api/admin${route}`, {
      method,
      headers: { 'x-admin-token': token, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    console.error(`Could not reach Pigeon on port ${config.port}. Is the server running?`);
    process.exit(1);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error(data.error ?? `The server answered ${res.status}.`);
    process.exit(1);
  }
  return data;
}

const when = (ms) => new Date(ms).toLocaleString();

/** Where a person last opened Pigeon: the desktop app (with its version) or a browser. */
const openedIn = (p) =>
  p.app === 'desktop' ? `desktop app ${p.appVersion}` : p.app === 'browser' ? 'browser' : 'not known yet';

function table(rows, columns) {
  if (rows.length === 0) return console.log('Nothing to show.');
  const widths = columns.map((col) =>
    Math.max(col.title.length, ...rows.map((row) => String(col.value(row)).length)),
  );
  const line = (cells) => cells.map((cell, i) => String(cell).padEnd(widths[i])).join('  ');
  console.log(line(columns.map((col) => col.title)));
  console.log(line(widths.map((w) => '-'.repeat(w))));
  for (const row of rows) console.log(line(columns.map((col) => col.value(row))));
}

switch (command) {
  case 'usage': {
    const u = await call('GET', '/usage');
    console.log(`Data folder    ${u.dataDir}`);
    console.log(`Stored files   ${u.files} in ${u.items} shared item(s), ${formatBytes(u.bytes)}`);
    console.log(`Free disk      ${u.free === null ? 'unknown' : formatBytes(u.free)}`);
    console.log(`Rooms          ${u.rooms}`);
    console.log(`Devices        ${u.devices} known, ${u.online} online now`);
    break;
  }
  case 'list': {
    const { items } = await call('GET', '/items');
    items.sort((a, b) => b.bytes - a.bytes);
    table(items, [
      { title: 'ID', value: (i) => i.id },
      { title: 'Size', value: (i) => formatBytes(i.bytes) },
      { title: 'Files', value: (i) => i.files },
      { title: 'Where', value: (i) => i.where },
      { title: 'From', value: (i) => i.sender },
      { title: 'Shared', value: (i) => when(i.createdAt) },
      { title: 'Expires', value: (i) => (i.expiresAt ? when(i.expiresAt) : 'never') },
      { title: 'First file or text', value: (i) => i.label.replace(/\s+/g, ' ').slice(0, 40) },
    ]);
    break;
  }
  case 'delete': {
    if (!arg) {
      console.error('Give the item id, as shown by:  npm run admin -- list');
      process.exit(1);
    }
    await call('DELETE', `/items/${encodeURIComponent(arg)}`);
    console.log('Deleted.');
    break;
  }
  case 'purge': {
    const days = Number(arg);
    if (arg === undefined || !(days >= 0)) {
      console.error('Give a number of days, for example:  npm run admin -- purge 30');
      process.exit(1);
    }
    const result = await call('POST', '/purge', { olderThanDays: days });
    console.log(`Deleted ${result.removed} item(s), freeing ${formatBytes(result.bytes)}.`);
    break;
  }
  case 'rooms': {
    const { rooms } = await call('GET', '/rooms');
    table(rooms, [
      { title: 'ID', value: (r) => r.id },
      { title: 'Name', value: (r) => r.name },
      { title: 'PIN', value: (r) => (r.locked ? 'yes' : 'no') },
      { title: 'Created by', value: (r) => r.createdBy },
      { title: 'Items', value: (r) => r.items },
      { title: 'Size', value: (r) => formatBytes(r.bytes) },
    ]);
    break;
  }
  case 'delete-room': {
    if (!arg) {
      console.error('Give the room id, as shown by:  npm run admin -- rooms');
      process.exit(1);
    }
    await call('DELETE', `/rooms/${encodeURIComponent(arg)}`);
    console.log('Room deleted.');
    break;
  }
  case 'people': {
    const { people } = await call('GET', '/people');
    people.sort((a, b) => b.lastSeen - a.lastSeen);
    table(people, [
      { title: 'ID', value: (p) => p.id },
      { title: 'Name', value: (p) => p.name },
      { title: 'Device', value: (p) => p.kind },
      { title: 'Opens Pigeon in', value: openedIn },
      { title: 'Online', value: (p) => (p.online ? 'yes' : 'no') },
      { title: 'First visit', value: (p) => when(p.createdAt) },
      { title: 'Last seen', value: (p) => when(p.lastSeen) },
    ]);
    break;
  }
  case 'delete-person': {
    if (!arg) {
      console.error('Give the person id, as shown by:  npm run admin -- people');
      process.exit(1);
    }
    await call('DELETE', `/people/${encodeURIComponent(arg)}`);
    console.log('Person removed. If their browser opens Pigeon again, they start as a new person.');
    break;
  }
  case 'staff': {
    const { staff } = await call('GET', '/staff');
    table(staff.filter((m) => !m.removedAt), [
      { title: 'ID', value: (m) => m.id },
      { title: 'Name', value: (m) => m.name },
      { title: 'Approver', value: (m) => (m.approver ? 'yes' : 'no') },
      { title: 'Admin', value: (m) => (m.admin ? 'yes' : 'no') },
      { title: 'Signed in on', value: (m) => `${m.devices} device(s)` },
      { title: 'Added', value: (m) => when(m.createdAt) },
    ]);
    break;
  }
  case 'add-staff': {
    const roles = String(arg2 ?? '').toLowerCase().split(/[,+\s]+/).filter(Boolean);
    if (!arg || roles.length === 0 || roles.some((r) => r !== 'admin' && r !== 'approver')) {
      console.error('Give a name and the roles, for example:  npm run admin -- add-staff "Meera" admin,approver');
      process.exit(1);
    }
    const { member, pin } = await call('POST', '/staff', {
      name: arg,
      admin: roles.includes('admin'),
      approver: roles.includes('approver'),
    });
    console.log(`Added ${member.name}. Their PIN is:  ${pin}`);
    console.log('Give it to them in person. They can change it after signing in, under Orders.');
    break;
  }
  case 'reset-pin': {
    if (!arg) {
      console.error('Give the id, as shown by:  npm run admin -- staff');
      process.exit(1);
    }
    const { member, pin } = await call('POST', `/staff/${encodeURIComponent(arg)}/pin`);
    console.log(`New PIN for ${member.name}:  ${pin}`);
    console.log('They are signed out on every device until they sign in with it.');
    break;
  }
  case 'remove-staff': {
    if (!arg) {
      console.error('Give the id, as shown by:  npm run admin -- staff');
      process.exit(1);
    }
    const { adminsLeft } = await call('DELETE', `/staff/${encodeURIComponent(arg)}`);
    console.log('Removed.');
    if (adminsLeft === 0) console.log('There is no admin left. Add one with:  npm run admin -- add-staff "<name>" admin');
    break;
  }
  case 'move-requests': {
    if (!arg || !arg2) {
      console.error('Give the old device or person id and the new device id:  npm run admin -- move-requests <from> <to>');
      process.exit(1);
    }
    const { moved } = await call('POST', '/requests/move', { from: arg, to: arg2 });
    console.log(`Moved ${moved} request(s).`);
    break;
  }
  default:
    console.error(`Unknown command "${command}".`);
    console.log(HELP);
    process.exit(1);
}
