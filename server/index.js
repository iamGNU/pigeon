import QRCode from 'qrcode';
import { createApp } from './app.js';
import { lanUrls } from './netinfo.js';
import { formatBytes } from './files.js';
import { announceLocalName } from './localname.js';

let instance;
try {
  instance = createApp();
} catch (err) {
  console.error(`Pigeon could not start: ${err.message}`);
  process.exit(1);
}
const { config, store } = instance;

let port;
try {
  port = await instance.listen();
} catch (err) {
  if (err.code === 'EADDRINUSE') {
    console.error(
      `Port ${config.port} is already in use. Stop the other program, or start Pigeon on ` +
        `another port, for example:  PORT=8081 npm start`,
    );
  } else if (err.code === 'EACCES') {
    console.error(`This user is not allowed to use port ${config.port}. Try a port above 1024.`);
  } else {
    console.error(`Pigeon could not start: ${err.message}`);
  }
  process.exit(1);
}

const announced = config.localName
  ? await announceLocalName([config.localName, ...config.previousNames])
  : null;
if (announced) instance.setAnnouncedName(announced.name);

const urls = await lanUrls(port, announced?.name);
console.log(`\n  ${config.appName} is running.\n`);
if (urls.length === 0) {
  console.log('  No network connection was found. On this machine, open:');
  console.log(`    http://localhost:${port}\n`);
} else {
  console.log('  Everyone on the same network can open:');
  for (const url of urls) console.log(`    ${url}`);
  if (announced) {
    console.log(`\n  The first one is a name that stays the same. If a device cannot open it,`);
    console.log('  use the numeric address instead.');
    for (const old of announced.names.slice(1)) {
      console.log(`  The old address http://${old} still works and forwards people here.`);
    }
  }
  console.log(`\n  On this machine you can also use http://localhost:${port}`);
  console.log('\n  Phones can scan this code:\n');
  const qr = await QRCode.toString(urls[0], { type: 'terminal', small: true });
  console.log(qr.replace(/^/gm, '    '));
}
console.log(`  Files are stored in ${config.dataDir}`);
console.log(`  Each file can be up to ${formatBytes(config.maxFileSize)}.`);
console.log(`  ${store.items.size} shared item(s), ${formatBytes(store.totalBytes())} in use.`);
console.log('\n  Press Ctrl+C to stop.\n');

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  console.log('\n  Stopping Pigeon...');
  const force = setTimeout(() => process.exit(0), 5000);
  force.unref();
  try {
    await announced?.stop();
    await instance.close();
  } catch (err) {
    console.error(err.message);
  }
  process.exit(0);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
