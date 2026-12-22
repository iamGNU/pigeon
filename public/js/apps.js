// Getting Pigeon onto a computer as an app, or onto a phone's home screen.
import { h, prefs, formatBytes } from './util.js';
import { state } from './state.js';
import { api } from './api.js';
import { icon } from './icons.js';
import { openDialog, shareAddress } from './dialogs.js';

const desktop = window.pigeonDesktop ?? null;

/** 'windows', 'mac', 'linux', 'iphone', 'android' or 'other'. */
export function thisSystem() {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'iphone';
  if (/Android/.test(ua)) return 'android';
  if (/Windows/.test(ua)) return 'windows';
  if (/Macintosh|Mac OS X/.test(ua)) return 'mac';
  if (/Linux|X11|CrOS/.test(ua)) return 'linux';
  return 'other';
}

export const isPhone = () => ['iphone', 'android'].includes(thisSystem());
export const inDesktopApp = () => Boolean(desktop);
export const desktopVersion = () => desktop?.version ?? '';

const SYSTEM_NAMES = { windows: 'Windows', mac: 'Mac', linux: 'Linux' };

function fileLabel(file) {
  if (file.platform === 'windows') return 'Windows installer';
  if (file.platform === 'mac') return file.arch === 'arm64' ? 'Mac (Apple chip)' : file.arch === 'x64' ? 'Mac (Intel)' : 'Mac';
  if (file.name.endsWith('.deb')) return 'Linux: Ubuntu, Debian, Mint (.deb)';
  if (file.name.endsWith('.rpm')) return 'Linux: Fedora (.rpm)';
  if (file.name.endsWith('.AppImage')) return 'Linux: any other (.AppImage)';
  return file.name;
}

function downloadButton(file, primary) {
  return h(
    `a.btn${primary ? '.primary' : ''}.download-btn`,
    { href: `/downloads/${encodeURIComponent(file.name)}`, download: file.name },
    icon('download'),
    h('span', fileLabel(file)),
    h('small', formatBytes(file.size)),
  );
}

const FIRST_RUN = {
  windows: [
    'Open the downloaded file. Pigeon installs and opens by itself.',
    'If Windows says “Windows protected your PC”, click More info, then Run anyway. It says this because the app is free and not signed with a paid certificate.',
  ],
  mac: [
    'Open the downloaded file and drag Pigeon into Applications.',
    'Open Pigeon. The first time, macOS says it cannot check the app: click Done, open System Settings, Privacy & Security, scroll down and click Open Anyway. It says this because the app is free and not signed with a paid Apple certificate.',
  ],
  linux: [
    'Ubuntu, Debian or Mint: open the .deb file with the software installer, or run sudo apt install ./ followed by the file name.',
    'Other Linux: right-click the .AppImage, open Properties, allow it to run as a program, then double-click it.',
  ],
};

/** Settings → Get the desktop app. */
export async function desktopAppDialog() {
  const system = thisSystem();
  const address = (shareAddress() ?? location.origin).replace(/^http:\/\//, '');
  const body = h('div.app-get');
  const handle = openDialog({ title: 'Get the desktop app', body });

  if (isPhone()) {
    body.append(
      h('p', 'The desktop app is for computers. On this phone, add Pigeon to the home screen instead, so it opens like an app.'),
      homeScreenSteps(),
    );
    return handle;
  }

  body.append(
    h(
      'ul.app-perks',
      h('li', icon('bell'), 'Notifications on your computer, even when the window is closed'),
      h('li', icon('clock'), 'Starts when you log in, and waits in the tray (menu bar on a Mac)'),
      h('li', icon('monitor'), 'Pigeon in a window of its own, with a count of what is new'),
    ),
    h('p.muted', 'Loading the downloads…'),
  );

  let info;
  try {
    info = await api('GET', '/api/desktop');
  } catch {
    info = { files: [], releases: null };
  }
  body.lastChild.remove();

  const mine = info.files.filter((f) => f.platform === system);
  const others = info.files.filter((f) => f.platform !== system);
  if (info.files.length) {
    if (mine.length) {
      body.append(h('div.download-list', mine.map((file, index) => downloadButton(file, index === 0))));
    } else {
      body.append(h('p', `There is no download for ${SYSTEM_NAMES[system] ?? 'this computer'} on this Pigeon yet.`));
    }
    if (others.length) {
      body.append(
        h('details.other-systems', h('summary', 'Other systems'), h('div.download-list', others.map((file) => downloadButton(file, false)))),
      );
    }
  } else {
    body.append(
      h('p', 'The installers are not on this Pigeon yet.'),
      info.releases
        ? h(
            'div.download-list',
            h('a.btn.primary', { href: info.releases, target: '_blank', rel: 'noopener noreferrer' }, icon('external'), 'Download from GitHub'),
          )
        : null,
      h(
        'p.muted.small-print',
        'That needs the internet. Whoever runs Pigeon can put the installers here for everyone with: ',
        h('code', 'npm run admin -- get-desktop'),
      ),
    );
  }

  const steps = FIRST_RUN[system];
  body.append(
    h(
      'div.first-run',
      h('h3', 'Then'),
      h(
        'ol',
        (steps ?? []).map((step) => h('li', step)),
        h('li', 'If the app asks for Pigeon’s address, type ', h('b', address), '.'),
        h(
          'li',
          'The app counts as a new device. To be the same person as here: in this browser open Settings, “My devices”, and in the app open Settings, “Link to my other device”, and type the code.',
        ),
      ),
    ),
  );
  return handle;
}

// --- phones: add to home screen

export function homeScreenSteps() {
  const system = thisSystem();
  const steps =
    system === 'iphone'
      ? ['In Safari, tap the Share button (the square with an arrow).', 'Tap Add to Home Screen, then Add.']
      : system === 'android'
        ? ['In Chrome, tap ⋮ at the top right.', 'Tap Add to Home screen, then Add.']
        : ['Open the browser menu.', 'Choose Add to Home screen.'];
  return h('ol.home-steps', steps.map((step) => h('li', step)), h('li', 'Pigeon’s icon now opens it straight away.'));
}

export function homeScreenDialog() {
  openDialog({ title: 'Add Pigeon to your home screen', body: [h('p', 'So Pigeon opens like an app, with one tap.'), homeScreenSteps()] });
}

/** Opened from the home screen, as an app of its own. */
export const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

/** A one-time tip on phones, until it is added or dismissed. */
export function homeScreenTip(onDone) {
  if (!isPhone() || isStandalone() || prefs.get('homeTipDone', false)) return null;
  const done = () => {
    prefs.set('homeTipDone', true);
    onDone();
  };
  return h(
    'div.home-tip',
    h('span.home-tip-icon', icon('phone')),
    h(
      'div.home-tip-text',
      h('strong', `Put ${state.app.name} on your home screen`),
      h('span', 'It then opens with one tap, like an app.'),
      h(
        'button.link-btn',
        {
          type: 'button',
          onclick: () => {
            done();
            homeScreenDialog();
          },
        },
        'Show me how',
      ),
    ),
    h('button.icon-btn', { type: 'button', title: 'Not now', 'aria-label': 'Hide this tip', onclick: done }, icon('x')),
  );
}
