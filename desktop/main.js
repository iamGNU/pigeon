// Pigeon for the desktop: the office's Pigeon page in a window of its own,
// with system notifications, an unread count, a tray icon and start on login.
'use strict';

const {
  app,
  BrowserWindow,
  Menu,
  Notification,
  Tray,
  ipcMain,
  nativeImage,
  nativeTheme,
  net,
  session,
  shell,
} = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { fileURLToPath } = require('node:url');

const DEFAULT_SERVER = 'http://pigeon.local';
const isMac = process.platform === 'darwin';
const isWindows = process.platform === 'win32';
const isLinux = process.platform === 'linux';
const asset = (name) => path.join(__dirname, 'assets', name);
const CONNECT_PAGE = path.join(__dirname, 'connect.html');

// For development: run a second copy with its own settings and sign-in.
if (process.env.PIGEON_USER_DATA) app.setPath('userData', path.resolve(process.env.PIGEON_USER_DATA));

app.setAppUserModelId('com.pigeon.desktop'); // Windows shows notifications as from "Pigeon"

let settings = {
  server: DEFAULT_SERVER,
  startOnLogin: true,
  bounds: null,
  toldAboutTray: false,
};
let win = null;
let tray = null;
let quitting = false;
let unread = 0;

// --- settings, kept next to the app's other data

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');

function loadSettings() {
  try {
    const saved = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
    settings = { ...settings, ...saved };
  } catch {
    /* first start */
  }
  settings.server = normaliseAddress(settings.server) ?? DEFAULT_SERVER;
}

function saveSettings() {
  try {
    fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
    const temp = `${settingsFile()}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(settings, null, 2));
    fs.renameSync(temp, settingsFile());
  } catch (err) {
    console.error('Could not save the settings:', err.message);
  }
}

// --- the server's address

/** "pigeon.local", "192.168.1.20:8080" or a full address, as an origin; null if it is not one. */
function normaliseAddress(input) {
  const text = String(input ?? '').trim();
  if (!text) return null;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `http://${text}`);
    if (!['http:', 'https:'].includes(url.protocol) || !url.hostname) return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** The address as people type it: no "http://". */
const displayAddress = (origin) => origin.replace(/^http:\/\//, '');

const isServerUrl = (url) => {
  try {
    return new URL(url).origin === settings.server;
  } catch {
    return false;
  }
};

const isConnectPage = (url) => {
  try {
    return path.relative(CONNECT_PAGE, fileURLToPath(new URL(url))) === '';
  } catch {
    return false;
  }
};

/** 'ok', 'unreachable', or 'not-pigeon' when something else answers at that address. */
async function checkServer(origin) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await net.fetch(`${origin}/api/health`, { signal: controller.signal, cache: 'no-store' });
    if (!res.ok) return 'not-pigeon';
    const body = await res.json().catch(() => null);
    return body?.app === 'pigeon' ? 'ok' : 'not-pigeon';
  } catch {
    return 'unreachable';
  } finally {
    clearTimeout(timer);
  }
}

function showConnectPage(query = {}) {
  setUnread(0);
  win?.loadFile(CONNECT_PAGE, { query });
}

function openServer() {
  win?.loadURL(settings.server);
}

// --- the window

function createWindow(startHidden) {
  const dark = nativeTheme.shouldUseDarkColors;
  win = new BrowserWindow({
    width: 1180,
    height: 800,
    ...(settings.bounds ?? {}),
    minWidth: 380,
    minHeight: 480,
    show: false,
    title: 'Pigeon',
    icon: isLinux ? asset('icon.png') : undefined, // Windows and macOS use the app's own icon
    backgroundColor: dark ? '#0e1116' : '#f4f5f7',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: true,
      backgroundThrottling: false, // keep receiving updates while hidden in the tray
      additionalArguments: [`--pigeon-version=${app.getVersion()}`],
    },
  });

  win.once('ready-to-show', () => {
    if (!startHidden) win.show();
  });

  win.on('close', (event) => {
    settings.bounds = win.getNormalBounds();
    saveSettings();
    if (quitting) return;
    // Closing the window keeps Pigeon running, so notifications still arrive.
    event.preventDefault();
    win.hide();
    if (!settings.toldAboutTray && !isMac) {
      settings.toldAboutTray = true;
      saveSettings();
      showNotification({
        title: 'Pigeon is still running',
        body: 'You will still get notifications. Open it again from the Pigeon icon in the tray or your apps menu.',
      });
    }
  });

  // The page could not load at all: the server is off, or the network changed.
  win.webContents.on('did-fail-load', (_event, code, _description, url, isMainFrame) => {
    if (!isMainFrame || code === -3 /* aborted, e.g. by a new navigation */) return;
    if (isConnectPage(url)) return;
    showConnectPage({ problem: 'unreachable' });
  });

  win.webContents.on('render-process-gone', (_event, details) => {
    if (details.reason !== 'clean-exit') win.reload();
  });

  win.on('closed', () => {
    win = null; // a new one opens the next time Pigeon is asked for
  });

  win.webContents.on('page-title-updated', (event) => {
    event.preventDefault();
    win.setTitle('Pigeon');
  });

  showConnectPage();
}

function showWindow() {
  if (!win || win.isDestroyed()) return createWindow(false);
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// Pages from the server stay in the app; everything else opens in the browser.
function openOutside(url) {
  try {
    const { protocol } = new URL(url);
    if (['http:', 'https:', 'mailto:'].includes(protocol)) shell.openExternal(url);
  } catch {
    /* not a link */
  }
}

app.on('web-contents-created', (_event, contents) => {
  contents.on('will-navigate', (event, url) => {
    if (isServerUrl(url)) return;
    event.preventDefault();
    openOutside(url);
  });
  contents.setWindowOpenHandler(({ url }) => {
    // A picture or PDF from Pigeon opens in a window of its own, signed in like this one.
    if (isServerUrl(url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          autoHideMenuBar: true,
          icon: isLinux ? asset('icon.png') : undefined,
          webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, preload: undefined },
        },
      };
    }
    openOutside(url);
    return { action: 'deny' };
  });
});

// --- downloads go straight to the Downloads folder, as in a browser

function freePath(folder, name) {
  const safe = path.basename(name || 'download').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') || 'download';
  const { name: stem, ext } = path.parse(safe);
  let candidate = path.join(folder, safe);
  for (let n = 1; fs.existsSync(candidate); n++) candidate = path.join(folder, `${stem} (${n})${ext}`);
  return candidate;
}

function handleDownloads() {
  session.defaultSession.on('will-download', (_event, item) => {
    item.setSavePath(freePath(app.getPath('downloads'), item.getFilename()));
    item.on('updated', () => {
      const total = item.getTotalBytes();
      if (total > 0) win?.setProgressBar(item.getReceivedBytes() / total);
    });
    item.once('done', (_e, state) => {
      win?.setProgressBar(-1);
      const file = item.getSavePath();
      if (state === 'completed') {
        showNotification({ title: 'Downloaded', body: path.basename(file), onClick: () => shell.showItemInFolder(file) });
      } else if (state === 'interrupted') {
        showNotification({ title: 'Download failed', body: path.basename(file) });
      }
    });
  });
}

// --- notifications and the unread count

const shown = new Map(); // tag -> notification, kept so clicks still work later

function showNotification({ title, body, tag, onClick }) {
  if (!Notification.isSupported()) return;
  const note = new Notification({
    title: String(title ?? '').slice(0, 120),
    body: String(body ?? '').slice(0, 300),
    icon: isLinux ? asset('icon.png') : undefined,
    silent: true, // the page plays Pigeon's own sound
  });
  const key = tag ?? Symbol('note');
  shown.get(key)?.close();
  shown.set(key, note);
  if (shown.size > 30) shown.delete(shown.keys().next().value);
  note.on('click', () => {
    showWindow();
    onClick?.();
  });
  note.on('close', () => {
    if (shown.get(key) === note) shown.delete(key);
  });
  note.show();
}

function setUnread(count) {
  unread = count;
  const label = count > 99 ? '99+' : String(count);
  if (isMac) app.dock?.setBadge(count ? label : '');
  else if (isLinux) app.setBadgeCount(count);
  else if (isWindows && win && !win.isDestroyed()) {
    win.setOverlayIcon(count ? nativeImage.createFromPath(asset('badge.png')) : null, count ? `${label} new` : '');
  }
  updateTray();
}

ipcMain.on('notify', (event, message) => {
  if (!isServerUrl(event.senderFrame?.url)) return;
  const tag = typeof message?.tag === 'string' ? message.tag.slice(0, 80) : undefined;
  showNotification({
    title: message?.title,
    body: message?.body,
    tag,
    onClick: () => win?.webContents.send('notification-click', tag),
  });
});

ipcMain.on('badge', (event, count) => {
  if (!isServerUrl(event.senderFrame?.url)) return;
  setUnread(Math.max(0, Math.min(9999, Math.floor(Number(count)) || 0)));
});

// --- the connect page

ipcMain.handle('connect-info', (event) => {
  if (!isConnectPage(event.senderFrame?.url)) return null;
  return { address: displayAddress(settings.server), usual: displayAddress(DEFAULT_SERVER) };
});

ipcMain.handle('connect', async (event, address) => {
  if (!isConnectPage(event.senderFrame?.url)) return { ok: false, problem: 'unreachable' };
  const origin = address == null ? settings.server : normaliseAddress(address);
  if (!origin) return { ok: false, problem: 'address' };
  const result = await checkServer(origin);
  if (result !== 'ok') return { ok: false, problem: result, address: displayAddress(origin) };
  if (origin !== settings.server) {
    settings.server = origin;
    saveSettings();
  }
  openServer();
  return { ok: true };
});

ipcMain.handle('connect-cancel', (event) => {
  if (isConnectPage(event.senderFrame?.url)) openServer();
});

function changeServer() {
  showWindow();
  showConnectPage({ change: '1' });
}

// --- start when the person logs in

function linuxAutostart(enabled) {
  const file = path.join(app.getPath('appData'), 'autostart', 'pigeon.desktop');
  if (!enabled) return fs.rmSync(file, { force: true });
  const program = process.env.APPIMAGE ?? process.execPath;
  const quoted = `"${program.replace(/(["`$\\])/g, '\\$1')}"`;
  // An AppImage on newer Ubuntu only starts with this; keep it if Pigeon was started with it.
  const flags = app.commandLine.hasSwitch('no-sandbox') ? ' --no-sandbox' : '';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    [
      '[Desktop Entry]',
      'Type=Application',
      'Name=Pigeon',
      'Comment=Files and purchase requests for the office',
      `Exec=${quoted}${flags} --hidden`,
      'Terminal=false',
      'X-GNOME-Autostart-enabled=true',
      '',
    ].join('\n'),
  );
}

function applyStartOnLogin() {
  // A development copy never registers itself.
  const enabled = settings.startOnLogin && app.isPackaged;
  try {
    if (isLinux) linuxAutostart(enabled);
    else app.setLoginItemSettings({ openAtLogin: enabled, args: ['--hidden'] });
  } catch (err) {
    console.error('Could not change start on login:', err.message);
  }
}

// --- tray and menus

function trayImage() {
  if (isMac) {
    const image = nativeImage.createFromPath(asset('trayTemplate.png'));
    image.setTemplateImage(true); // macOS colours it for light and dark menu bars
    return image;
  }
  return nativeImage.createFromPath(asset(unread ? 'tray-unread.png' : 'tray.png'));
}

function trayMenu() {
  return Menu.buildFromTemplate([
    { label: unread ? `Open Pigeon (${unread > 99 ? '99+' : unread} new)` : 'Open Pigeon', click: showWindow },
    { type: 'separator' },
    {
      label: 'Start when I log in',
      type: 'checkbox',
      checked: settings.startOnLogin,
      click: (item) => {
        settings.startOnLogin = item.checked;
        saveSettings();
        applyStartOnLogin();
      },
    },
    { label: 'Change Pigeon’s address…', click: changeServer },
    { type: 'separator' },
    { label: 'Quit Pigeon', click: () => app.quit() },
  ]);
}

function updateTray() {
  if (!tray || tray.isDestroyed()) return;
  tray.setImage(trayImage());
  tray.setToolTip(unread ? `Pigeon: ${unread} new` : 'Pigeon');
  if (isMac) tray.setTitle(unread ? (unread > 99 ? '99+' : String(unread)) : '');
  tray.setContextMenu(trayMenu());
}

function createTray() {
  try {
    tray = new Tray(trayImage());
  } catch (err) {
    // Some Linux desktops have no tray; the apps menu still opens the window.
    console.error('No tray icon:', err.message);
    return;
  }
  if (!isMac) tray.on('click', showWindow);
  updateTray();
}

function appMenu() {
  const view = {
    label: 'View',
    submenu: [
      { role: 'reload' },
      { type: 'separator' },
      { role: 'resetZoom' },
      { role: 'zoomIn' },
      { role: 'zoomOut' },
      { type: 'separator' },
      { role: 'togglefullscreen' },
      ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' }]),
    ],
  };
  const pigeon = isMac
    ? {
        role: 'appMenu',
        submenu: [
          { role: 'about' },
          { type: 'separator' },
          { label: 'Change Pigeon’s address…', click: changeServer },
          { type: 'separator' },
          { role: 'hide' },
          { role: 'hideOthers' },
          { role: 'unhide' },
          { type: 'separator' },
          { role: 'quit' },
        ],
      }
    : {
        label: 'Pigeon',
        submenu: [
          { label: 'Change Pigeon’s address…', click: changeServer },
          { type: 'separator' },
          { label: 'Quit Pigeon', accelerator: 'Ctrl+Q', click: () => app.quit() },
        ],
      };
  return Menu.buildFromTemplate([pigeon, { role: 'editMenu' }, view, { role: 'windowMenu' }]);
}

// --- start

function start() {
  const startHidden = process.argv.includes('--hidden') || (isMac && app.getLoginItemSettings().wasOpenedAtLogin);

  app.on('second-instance', showWindow); // opening Pigeon again shows the window that is already running
  app.on('activate', showWindow); // macOS: clicking the Dock icon
  app.on('before-quit', () => {
    quitting = true;
  });
  app.on('window-all-closed', () => {
    /* keep running in the tray */
  });

  app.whenReady().then(() => {
    loadSettings();
    Menu.setApplicationMenu(appMenu());
    // Only what Pigeon uses: notifications, and copying an address.
    session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
      const from = details?.requestingUrl ?? contents.getURL();
      callback(isServerUrl(from) && ['notifications', 'clipboard-sanitized-write', 'fullscreen'].includes(permission));
    });
    handleDownloads();
    createWindow(startHidden);
    createTray();
    applyStartOnLogin();
  });
}

if (app.requestSingleInstanceLock()) start();
else app.quit();
