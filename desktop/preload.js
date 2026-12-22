// The few things the page may ask of the desktop app. Nothing else of the
// computer is reachable from a page.
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const version = (process.argv.find((arg) => arg.startsWith('--pigeon-version=')) ?? '').split('=')[1] ?? '';

if (location.protocol === 'file:') {
  // The app's own "can't reach Pigeon" page.
  contextBridge.exposeInMainWorld('pigeonConnect', {
    info: () => ipcRenderer.invoke('connect-info'),
    connect: (address) => ipcRenderer.invoke('connect', address ?? null),
    cancel: () => ipcRenderer.invoke('connect-cancel'),
  });
} else {
  // Pigeon's own page, from the office server.
  contextBridge.exposeInMainWorld('pigeonDesktop', {
    version,
    platform: process.platform,
    notify: (message) =>
      ipcRenderer.send('notify', { title: String(message?.title ?? ''), body: String(message?.body ?? ''), tag: message?.tag ? String(message.tag) : undefined }),
    setBadge: (count) => ipcRenderer.send('badge', Number(count) || 0),
    onNotificationClick: (callback) => {
      ipcRenderer.on('notification-click', (_event, tag) => callback(tag));
    },
  });
}
