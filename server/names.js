const ADJECTIVES = [
  'Amber', 'Blue', 'Bold', 'Brave', 'Bright', 'Calm', 'Clever', 'Coral', 'Cosmic', 'Crimson',
  'Daring', 'Eager', 'Gentle', 'Golden', 'Happy', 'Indigo', 'Jade', 'Jolly', 'Kind', 'Lively',
  'Lucky', 'Mellow', 'Mighty', 'Misty', 'Nimble', 'Olive', 'Proud', 'Quick', 'Quiet', 'Rapid',
  'Royal', 'Ruby', 'Scarlet', 'Silver', 'Smart', 'Sunny', 'Swift', 'Teal', 'Violet', 'Witty',
];

const ANIMALS = [
  'Badger', 'Bear', 'Bison', 'Cheetah', 'Crane', 'Deer', 'Dolphin', 'Eagle', 'Falcon', 'Finch',
  'Fox', 'Gecko', 'Heron', 'Ibis', 'Jaguar', 'Koala', 'Lemur', 'Lion', 'Lynx', 'Macaw',
  'Moose', 'Otter', 'Owl', 'Panda', 'Parrot', 'Puffin', 'Rabbit', 'Raven', 'Robin', 'Seal',
  'Shark', 'Sparrow', 'Stork', 'Swan', 'Tiger', 'Toucan', 'Turtle', 'Whale', 'Wolf', 'Zebra',
];

/** How many avatar colours the front end defines (see --avatar-N in app.css). */
export const COLOR_COUNT = 10;

function pick(list) {
  return list[Math.floor(Math.random() * list.length)];
}

/** Returns a random name such as "Blue Fox" that is not in `taken` (a Set of lower-case names). */
export function randomName(taken = new Set()) {
  for (let i = 0; i < 50; i++) {
    const name = `${pick(ADJECTIVES)} ${pick(ANIMALS)}`;
    if (!taken.has(name.toLowerCase())) return name;
  }
  for (let n = 2; ; n++) {
    const name = `${pick(ADJECTIVES)} ${pick(ANIMALS)} ${n}`;
    if (!taken.has(name.toLowerCase())) return name;
  }
}

/** Works out the kind of device from the browser's User-Agent header. */
export function deviceKind(userAgent = '') {
  const ua = String(userAgent);
  if (/iPhone|iPod/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua)) return 'iPad';
  if (/Android/.test(ua)) return 'Android';
  if (/Windows/.test(ua)) return 'Windows';
  if (/Macintosh|Mac OS X/.test(ua)) return 'Mac';
  if (/CrOS/.test(ua)) return 'Chromebook';
  if (/Linux|X11/.test(ua)) return 'Linux';
  return 'Device';
}

/**
 * The version of the Pigeon desktop app, from its User-Agent header, or null for a
 * browser. Electron puts the app's name and version in it, like "Pigeon/1.0.2 ... Electron/45.8.2".
 */
export function desktopAppVersion(userAgent = '') {
  const ua = String(userAgent);
  if (!/\bElectron\/\d/.test(ua)) return null;
  return ua.match(/\bPigeon\/(\d+(?:\.\d+){0,3})\b/i)?.[1] ?? null;
}
