const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tela', {
  listSources: () => ipcRenderer.invoke('list-sources'),
  windowThumbs: () => ipcRenderer.invoke('window-thumbs'),
  selectSource: (id, audio) => ipcRenderer.invoke('select-source', id, audio),
  iceConfig: () => ipcRenderer.invoke('ice-config'),
  toggleFullscreen: () => ipcRenderer.invoke('toggle-fullscreen'),
  userName: () => ipcRenderer.invoke('user-name'),
  attention: () => ipcRenderer.send('attention'),
  // remote control
  controlStart: (sourceId, name) => ipcRenderer.invoke('control-start', sourceId, name),
  controlInput: (events) => ipcRenderer.send('control-input', events),
  controlStop: () => ipcRenderer.send('control-stop'),
  onControlEnded: (cb) => ipcRenderer.on('control-ended', () => cb()),
  setDriving: (on) => ipcRenderer.send('set-driving', !!on),
  // auto-update
  version: () => ipcRenderer.invoke('app-version'),
  onUpdate: (cb) => ipcRenderer.on('update-status', (_e, status) => cb(status)),
  applyUpdate: () => ipcRenderer.invoke('apply-update'),
  setBusy: (busy) => ipcRenderer.send('set-busy', !!busy),
});
