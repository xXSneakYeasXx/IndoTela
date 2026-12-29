const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tela', {
  listSources: () => ipcRenderer.invoke('list-sources'),
  windowThumbs: () => ipcRenderer.invoke('window-thumbs'),
  selectSource: (id, audio) => ipcRenderer.invoke('select-source', id, audio),
  iceConfig: () => ipcRenderer.invoke('ice-config'),
  toggleFullscreen: () => ipcRenderer.invoke('toggle-fullscreen'),
  userName: () => ipcRenderer.invoke('user-name'),
  onLeftFullscreen: (cb) => ipcRenderer.on('left-fullscreen', () => cb()),
  // settings and requests, see background.js
  configGet: () => ipcRenderer.invoke('config-get'),
  configSet: (key, value) => ipcRenderer.invoke('config-set', key, !!value),
  trayState: (state) => ipcRenderer.send('tray-state', state),
  onOpenSettings: (cb) => ipcRenderer.on('open-settings', () => cb()),
  promptOpen: (kind, name) => ipcRenderer.invoke('prompt-open', kind, name),
  promptClose: (kind) => ipcRenderer.send('prompt-close', kind),
  promptAnswer: (ok) => ipcRenderer.send('prompt-answer', !!ok),
  // access with a password, see access.js
  access: (what, ...args) => ipcRenderer.invoke('access-' + what, ...args),
  // administrator mode, see admin.js
  adminGet: () => ipcRenderer.invoke('admin-get'),
  adminSet: (on) => ipcRenderer.invoke('admin-set', !!on),
  openDownloads: () => ipcRenderer.invoke('open-downloads'),
  // remote control
  controlStart: (sourceId, name) => ipcRenderer.invoke('control-start', sourceId, name),
  controlInput: (events) => ipcRenderer.send('control-input', events),
  controlHideCursor: () => ipcRenderer.invoke('control-hide-cursor'),
  onControlCursor: (cb) => ipcRenderer.on('control-cursor', (_e, shape) => cb(shape)),
  controlStop: () => ipcRenderer.send('control-stop'),
  controlShrink: (small) => ipcRenderer.send('control-shrink', !!small),
  onControlEnded: (cb) => ipcRenderer.on('control-ended', () => cb()),
  setDriving: (on) => ipcRenderer.send('set-driving', !!on),
  // auto-update
  version: () => ipcRenderer.invoke('app-version'),
  onUpdate: (cb) => ipcRenderer.on('update-status', (_e, status) => cb(status)),
  applyUpdate: () => ipcRenderer.invoke('apply-update'),
  setBusy: (busy) => ipcRenderer.send('set-busy', !!busy),
});
