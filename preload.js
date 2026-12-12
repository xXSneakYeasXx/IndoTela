const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tela', {
  listSources: () => ipcRenderer.invoke('list-sources'),
  selectSource: (id, audio) => ipcRenderer.invoke('select-source', id, audio),
  toggleFullscreen: () => ipcRenderer.invoke('toggle-fullscreen'),
});
