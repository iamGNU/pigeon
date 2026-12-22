import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const MB = 1024 * 1024;

const DEFAULTS = {
  appName: 'Pigeon',
  port: 8080,
  host: '0.0.0.0',
  dataDir: 'data',
  maxFileSizeMB: 2048,
  minFreeDiskMB: 1024,
  maxFilesPerShare: 1000,
  currency: '₹', // shown before prices in the order tracker
  localName: 'pigeon', // answers to http://pigeon.local; '' turns this off
  // Earlier names that still answer, and forward people to the new address as
  // the same person (the app was called LocalShare at first).
  previousNames: ['localshare'],
  // Where the desktop app's releases are published (owner/repository on GitHub).
  desktopRepo: 'iamGNU/pigeon',
};

/**
 * Settings come from, in rising priority: defaults, config.json in the project
 * folder, environment variables (PORT, HOST, DATA_DIR), then `overrides`.
 */
export function loadConfig(overrides = {}) {
  let fromFile = {};
  const cfgPath =
    process.env.PIGEON_CONFIG || process.env.LOCALSHARE_CONFIG || path.join(ROOT, 'config.json');
  if (fs.existsSync(cfgPath)) {
    try {
      fromFile = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    } catch (err) {
      throw new Error(`Could not read ${cfgPath}: ${err.message}`);
    }
  }

  const fromEnv = {};
  if (process.env.PORT) fromEnv.port = Number(process.env.PORT);
  if (process.env.HOST) fromEnv.host = process.env.HOST;
  if (process.env.DATA_DIR) fromEnv.dataDir = process.env.DATA_DIR;

  const raw = { ...DEFAULTS, ...fromFile, ...fromEnv, ...overrides };

  const port = Number(raw.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid port: ${raw.port}`);
  }
  for (const key of ['maxFileSizeMB', 'minFreeDiskMB', 'maxFilesPerShare']) {
    if (!(Number(raw[key]) >= 0)) throw new Error(`Invalid ${key}: ${raw[key]}`);
  }

  const label = (value, key) => {
    const name = String(value ?? '').trim().toLowerCase().replace(/\.local$/, '');
    if (name && !/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(name)) {
      throw new Error(`Invalid ${key} "${value}": use letters, digits and hyphens only.`);
    }
    return name;
  };
  const localName = label(raw.localName, 'localName');
  if (!Array.isArray(raw.previousNames)) throw new Error('previousNames must be a list of names.');
  const previousNames = raw.previousNames
    .map((name) => label(name, 'previousNames entry'))
    .filter((name) => name && name !== localName);

  const desktopRepo = String(raw.desktopRepo ?? '').trim();
  if (desktopRepo && !/^[\w.-]+\/[\w.-]+$/.test(desktopRepo)) {
    throw new Error(`Invalid desktopRepo "${raw.desktopRepo}": use owner/repository.`);
  }

  return {
    appName: String(raw.appName),
    localName,
    previousNames: localName ? previousNames : [],
    port,
    host: String(raw.host),
    dataDir: path.resolve(ROOT, String(raw.dataDir)),
    maxFileSize: Math.floor(Number(raw.maxFileSizeMB) * MB),
    minFreeDisk: Math.floor(Number(raw.minFreeDiskMB) * MB),
    maxFilesPerShare: Math.floor(Number(raw.maxFilesPerShare)),
    currency: String(raw.currency ?? '').slice(0, 8),
    desktopRepo,
  };
}
