const { app, BrowserWindow, desktopCapturer, session, ipcMain, screen } = require('electron');
const path = require('path');
const updater = require('./updater');
const control = require('./control');
const background = require('./background');
const access = require('./access');
const admin = require('./admin');
const cursor = require('./control-cursor');

// Started by an update to replace the old .exe: no window, see updater.js
const guarding = cursor.guard(); // the helper of control-cursor.js: waits and exits
const swapping = !guarding && updater.handleSwapMode();

// Prefer GPU encoding/decoding and avoid throttling when the window is in background
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

// Separate profile when TELA_PROFILE is set (lets two copies run on one PC for testing)
if (/^\w+$/.test(admin.profile)) app.setPath('userData', path.join(app.getPath('temp'), 'indotela-' + admin.profile));

// Setting up administrator mode, or handing over to the task that opens the app with full rights
background.load();
const handedOver = guarding || !swapping && admin.early({ adminMode: background.get('adminMode'), hiddenArg: background.HIDDEN_ARG });

// One copy at a time: opening the .exe again just shows the one already running in the background
const primary = !handedOver && (swapping || app.requestSingleInstanceLock({ installed: admin.installed() }));
if (!primary) app.quit();
const startHidden = process.argv.includes(background.HIDDEN_ARG) || (primary && !swapping && admin.takeNote());

let win;
let pendingSource = null; // { id, audio }

function createWindow() {
  win = new BrowserWindow({
    width: 1400,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    show: false, // background.js shows it, unless started with Windows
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

  // getDisplayMedia() in the page is answered with the source the user picked in our own picker.
  // The source comes from the cache filled by list-sources, so no second (slow) enumeration happens here.
  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    if (!pendingSource) return callback({});
    const { id, audio } = pendingSource;
    pendingSource = null;
    let src = sourceCache.get(id);
    if (!src) {
      try {
        const type = id.startsWith('screen:') ? 'screen' : 'window';
        const fresh = await desktopCapturer.getSources({ types: [type], thumbnailSize: NO_THUMB });
        src = fresh.find((s) => s.id === id);
      } catch (_) {}
    }
    if (!src) return callback({});
    const streams = { video: src };
    if (audio) streams.audio = 'loopback';
    callback(streams);
  });

  cursor.recover();
  updater.init(win, { isHidden: background.isHidden, notify: background.notify });
  control.init(win, (id) => sourceCache.get(id), background);
  background.init(win, { hidden: startHidden, stopControl: control.stopFromHere, isBusy: updater.isBusy, screens: () => screenList, updater });
  admin.init(win, { background });
  access.init(win, { onEnter: (name) => background.notify('Entrada com senha', `${name} entrou neste PC pelo IndoTela com a senha de acesso.`) });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  // also warms up the capture backend, so the first "Compartilhar" opens faster
  refreshScreens();
  for (const ev of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(ev, refreshScreens);
}

// Screens offered in the tray menu, ready before it is opened
let screenList = [];
async function refreshScreens() {
  try {
    const found = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: NO_THUMB });
    const displays = screen.getAllDisplays(), main = String(screen.getPrimaryDisplay().id);
    for (const id of [...sourceCache.keys()]) if (id.startsWith('screen:')) sourceCache.delete(id);
    screenList = found.map((s, i) => {
      sourceCache.set(s.id, s);
      const d = displays.find((x) => String(x.id) === s.display_id);
      const size = d ? `${Math.round(d.size.width * d.scaleFactor)}x${Math.round(d.size.height * d.scaleFactor)}` : '';
      const details = [d && d.label, size, s.display_id === main && 'principal'].filter(Boolean).join(', ');
      return { id: s.id, label: `Tela ${i + 1}` + (details ? ` (${details})` : '') };
    });
  } catch (e) { console.warn('screens', e.message); }
}

// Window thumbnails are the slow part (~3 s), so the picker gets the list first and the window
// previews afterwards. Screen previews are cheap and come with the first answer.
const NO_THUMB = { width: 0, height: 0 };
const sourceCache = new Map();

ipcMain.handle('list-sources', async () => {
  const [screens, windows] = await Promise.all([
    desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 320, height: 180 } }),
    desktopCapturer.getSources({ types: ['window'], thumbnailSize: NO_THUMB, fetchWindowIcons: true }),
  ]);
  sourceCache.clear();
  const all = [...screens, ...windows].filter((s) => !s.name.startsWith('IndoTela'));
  for (const s of all) sourceCache.set(s.id, s);
  const mainDisplay = String(screen.getPrimaryDisplay().id);
  return all.map((s) => {
    const isScreen = s.id.startsWith('screen:');
    return {
      id: s.id,
      name: s.name,
      isScreen,
      primary: isScreen && s.display_id === mainDisplay,
      thumb: isScreen ? s.thumbnail.toDataURL() : null,
      icon: !isScreen && s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.toDataURL() : null,
    };
  });
});

ipcMain.handle('window-thumbs', async () => {
  const windows = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 320, height: 180 } });
  const thumbs = {};
  for (const s of windows) {
    if (!sourceCache.has(s.id)) sourceCache.set(s.id, s);
    if (!s.thumbnail.isEmpty()) thumbs[s.id] = s.thumbnail.toDataURL();
  }
  return thumbs;
});

// Relay (TURN) server for when a direct connection is impossible. turn-config.json is kept out of git
// (see turn-config.example.json) and packed into the .exe at build time.
ipcMain.handle('ice-config', () => {
  let turn = null;
  try {
    const c = JSON.parse(require('fs').readFileSync(path.join(__dirname, 'turn-config.json'), 'utf8'));
    if (c.urls && c.username && c.credential) turn = { urls: c.urls, username: c.username, credential: c.credential };
  } catch (_) {}
  return { turn, forceRelay: process.env.INDOTELA_FORCE_RELAY === '1' };
});

ipcMain.handle('select-source', (_e, id, audio) => {
  pendingSource = { id, audio: !!audio };
  return true;
});

ipcMain.handle('user-name', () => {
  try { return require('os').userInfo().username || ''; } catch (_) { return ''; }
});

ipcMain.handle('toggle-fullscreen', () => {
  if (win) win.setFullScreen(!win.isFullScreen());
  return win ? win.isFullScreen() : false;
});

app.whenReady().then(() => { if (!swapping && primary) createWindow(); });
app.on('window-all-closed', () => app.quit());
