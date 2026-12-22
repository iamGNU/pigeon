import os from 'node:os';
import dgram from 'node:dgram';

const VIRTUAL = /^(docker|br-|veth|virbr|vmnet|vboxnet|tailscale|zt|utun|tun|tap|lo)|vEthernet|WSL|Loopback/i;

function isPrivate(ip) {
  return /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
}

/**
 * The address this machine uses to reach the rest of the network, found by
 * asking the system which local address a UDP socket would use. Nothing is
 * actually sent. Resolves to null when there is no network.
 */
function defaultRouteAddress() {
  return new Promise((resolve) => {
    const socket = dgram.createSocket('udp4');
    const done = (value) => {
      try {
        socket.close();
      } catch {
        /* already closed */
      }
      resolve(value);
    };
    socket.on('error', () => done(null));
    try {
      socket.connect(53, '192.0.2.1', () => {
        try {
          done(socket.address().address);
        } catch {
          done(null);
        }
      });
    } catch {
      done(null);
    }
  });
}

/** IPv4 addresses other devices on the network can use, most likely one first. */
export async function lanAddresses() {
  const found = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const addr of addrs ?? []) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      if (addr.address.startsWith('169.254.')) continue;
      found.push({ address: addr.address, virtual: VIRTUAL.test(name) });
    }
  }
  const primary = await defaultRouteAddress();
  const score = (entry) =>
    (entry.address === primary ? 0 : 4) + (entry.virtual ? 2 : 0) + (isPrivate(entry.address) ? 0 : 1);
  found.sort((a, b) => score(a) - score(b));
  return [...new Set(found.map((entry) => entry.address))];
}

/**
 * Addresses to hand out, best first. `name` is the announced local name
 * (for example "pigeon.local"), if there is one.
 */
export async function lanUrls(port, name = null) {
  const suffix = port === 80 ? '' : `:${port}`;
  const urls = (await lanAddresses()).map((address) => `http://${address}${suffix}`);
  return name && urls.length ? [`http://${name}${suffix}`, ...urls] : urls;
}
