// Desktop app installers kept on the server (data/downloads), so office
// computers can install Pigeon from Pigeon itself.
import fs from 'node:fs';
import path from 'node:path';

/** File names the server will offer: installers only, nothing else from that folder. */
export const INSTALLER = /^[\w.+-]+\.(exe|dmg|AppImage|deb|rpm|zip)$/;

function platformOf(name) {
  if (/\.exe$/i.test(name)) return 'windows';
  if (/\.dmg$/i.test(name) || /mac/i.test(name)) return 'mac';
  if (/\.(AppImage|deb|rpm)$/.test(name) || /linux/i.test(name)) return 'linux';
  return 'other';
}

function archOf(name) {
  if (/arm64|aarch64/i.test(name)) return 'arm64';
  if (/x64|amd64|x86_64/i.test(name)) return 'x64';
  return '';
}

/** The installers in a folder, with the system each one is for. */
export function listInstallers(dir) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .filter((name) => INSTALLER.test(name))
    .map((name) => {
      const stat = fs.statSync(path.join(dir, name));
      return { name, size: stat.size, platform: platformOf(name), arch: archOf(name), at: stat.mtimeMs };
    })
    .filter((file) => file.size > 0)
    .sort((a, b) => a.name.localeCompare(b.name));
}
