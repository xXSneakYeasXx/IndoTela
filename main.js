const { app, BrowserWindow, desktopCapturer, session, ipcMain } = require('electron');
const path = require('path');

// Prefer GPU encoding/decoding and avoid throttling when the window is in background
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

// Separate profile when TELA_PROFILE is set (lets two copies run on one PC for testing)
if (process.env.TELA_PROFILE) app.setPath('userData', path.join(app.getPath('temp'), 'indotela-' + process.env.TELA_PROFILE));

let win;
let pendingSource = null; // { id, audio }

function createWindow() {
  win = new BrowserWindow({
    width: 1400,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#0f1115',
    title: 'IndoTela',
    icon: path.join(__dirname, 'icones', 'icone-oficial.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  // getDisplayMedia() in the page is answered with the source the user picked in our own picker
  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    if (!pendingSource) return callback({});
    desktopCapturer.getSources({ types: ['screen', 'window'] }).then((sources) => {
      const src = sources.find((s) => s.id === pendingSource.id);
      if (!src) return callback({});
      const streams = { video: src };
      if (pendingSource.audio) streams.audio = 'loopback';
      pendingSource = null;
      callback(streams);
    }).catch(() => callback({}));
  });

  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

ipcMain.handle('list-sources', async () => {
  const sources = await desktopCapturer.getSources({
    types: ['screen', 'window'],
    thumbnailSize: { width: 320, height: 180 },
    fetchWindowIcons: false,
  });
  return sources
    .filter((s) => s.name !== 'IndoTela')
    .map((s) => ({
      id: s.id,
      name: s.name,
      isScreen: s.id.startsWith('screen:'),
      thumb: s.thumbnail.toDataURL(),
    }));
});

ipcMain.handle('select-source', (_e, id, audio) => {
  pendingSource = { id, audio: !!audio };
  return true;
});

ipcMain.handle('toggle-fullscreen', () => {
  if (win) win.setFullScreen(!win.isFullScreen());
  return win ? win.isFullScreen() : false;
});

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
