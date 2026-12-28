// Remote control, on the side that is being controlled.
//
// A session starts only when the person here clicks Permitir. While it lasts, a banner stays on top of
// everything with a stop button, and STOP_KEY ends it from anywhere. Input is dropped outside a session.
const { BrowserWindow, globalShortcut, ipcMain, screen } = require('electron');
const path = require('path');
const cursor = require('./control-cursor');

const STOP_KEY = 'Control+Alt+F12';
const SILENCE_MS = 3000; // the friend's app sends something at least every 500 ms

let win = null;
let getSource = () => null;
let background = null;
let session = null; // { displayId, banner, keys, buttons, last, timer }
let input = null;   // native module, loaded on first use

function releaseAll() {
  if (!session) return;
  for (const k of session.keys) input.key(k, false);
  for (const b of session.buttons) input.button(b, false);
  session.keys.clear(); session.buttons.clear();
}

function start(sourceId, name) {
  if (session) stop(false);
  const src = getSource(sourceId);
  if (!src || !String(sourceId).startsWith('screen:')) return { ok: false, error: 'compartilhe a tela inteira' };
  const displays = screen.getAllDisplays();
  const display = displays.find((d) => String(d.id) === String(src.display_id)) || (displays.length === 1 ? displays[0] : null);
  if (!display) return { ok: false, error: 'não achei o monitor compartilhado' };
  try { input = input || require('./control-input'); }
  catch (e) { console.error('control-input', e); return { ok: false, error: 'o Windows não deixou carregar o controle' }; }

  const hasKey = globalShortcut.register(STOP_KEY, () => stop(true));
  const silent = background.isSilent(); // smaller notice, but never without one
  const width = silent ? 300 : 520, height = silent ? 28 : 46;
  const banner = new BrowserWindow({
    width, height, x: Math.round(display.workArea.x + (display.workArea.width - width) / 2), y: display.workArea.y,
    frame: false, resizable: false, minimizable: false, maximizable: false, skipTaskbar: true, focusable: false,
    show: false, alwaysOnTop: true, title: 'IndoTela controle', transparent: true, hasShadow: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  banner.setAlwaysOnTop(true, 'screen-saver');
  banner.loadFile(path.join(__dirname, 'renderer', 'control-banner.html'), { query: { name: String(name || 'Seu amigo'), key: hasKey ? '1' : '', small: silent ? '1' : '' } });
  banner.once('ready-to-show', () => { if (!banner.isDestroyed()) banner.showInactive(); });
  banner.on('closed', () => { if (session && session.banner === banner) stop(true); }); // no banner, no control

  session = { displayId: display.id, banner, full: { width, height }, keys: new Set(), buttons: new Set(), last: Date.now() };
  session.timer = setInterval(() => { if (Date.now() - session.last > SILENCE_MS) releaseAll(); }, 500);
  background.stepAside();
  return { ok: true };
}

function stop(notify) {
  if (!session) return;
  releaseAll();
  const { banner, timer } = session;
  session = null;
  clearInterval(timer);
  globalShortcut.unregister(STOP_KEY);
  if (!banner.isDestroyed()) banner.destroy();
  background.stepBack();
  // the capture keeps the last pointer it saw, so one that goes on has to be reopened to show it again
  if (cursor.show() && win && !win.isDestroyed()) win.webContents.executeJavaScript('setTimeout(() => remoteControl.reopenCapture(), 200); 1', true).catch(() => {});
  if (notify && win && !win.isDestroyed()) win.webContents.send('control-ended');
}

const num = (v) => typeof v === 'number' && Number.isFinite(v);
function handle(e) {
  if (!Array.isArray(e)) return;
  const [t, a, b] = e;
  if (t === 'm' && num(a) && num(b)) {
    const display = screen.getAllDisplays().find((d) => d.id === session.displayId);
    if (!display) return;
    const r = screen.dipToScreenRect(null, display.bounds);
    const at = (v, start, size) => start + Math.round(Math.min(1, Math.max(0, v)) * (size - 1));
    input.move(at(a, r.x, r.width), at(b, r.y, r.height));
  } else if (t === 'd' && input.hasButton(a)) { session.buttons.add(a); input.button(a, true); }
  else if (t === 'u' && session.buttons.delete(a)) input.button(a, false);
  else if (t === 'w' && num(a) && num(b)) {
    const clamp = (v) => Math.round(Math.min(1200, Math.max(-1200, v)));
    if (b) input.wheel(clamp(b), false);
    if (a) input.wheel(clamp(a), true);
  } else if (t === 'kd' && input.hasKey(a)) { session.keys.add(a); input.key(a, true); }
  else if (t === 'ku' && session.keys.delete(a)) input.key(a, false);
  else if (t === 'r') releaseAll();
}

function init(mainWindow, sourceLookup, backgroundModule) {
  win = mainWindow; getSource = sourceLookup; background = backgroundModule;
  const fromApp = (e) => win && !win.isDestroyed() && e.sender === win.webContents;
  ipcMain.handle('control-start', (e, sourceId, name) => (fromApp(e) ? start(sourceId, name) : { ok: false }));
  ipcMain.handle('control-hide-cursor', (e) => !!session && fromApp(e) && cursor.hide((shape) => { if (win && !win.isDestroyed()) win.webContents.send('control-cursor', shape); }));
  ipcMain.on('control-input', (e, events) => {
    if (!session || !fromApp(e) || !Array.isArray(events)) return;
    session.last = Date.now();
    for (const ev of events.slice(0, 200)) { if (!session) return; handle(ev); }
  });
  // from the app window (already knows) or from the banner's button (the app has to be told)
  ipcMain.on('control-stop', (e) => stop(!fromApp(e)));
  // the dash on the notice shrinks it to a thin red tab: out of the way, but still there to be seen
  ipcMain.on('control-shrink', (e, small) => {
    if (!session || session.banner.isDestroyed() || e.sender !== session.banner.webContents) return;
    const { width, height } = small ? { width: 56, height: 8 } : session.full;
    const b = session.banner.getBounds();
    const area = screen.getDisplayMatching(b).workArea;
    const x = Math.round(b.x + (b.width - width) / 2);
    session.banner.setBounds({ x: Math.min(area.x + area.width - width, Math.max(area.x, x)), y: small ? area.y : Math.max(area.y, b.y), width, height });
    // Windows keeps a minimum window height, so cut the rest off (not drawn, and clicks go through)
    session.banner.setShape(small ? [{ x: 0, y: 0, width, height }] : []);
  });
  // while I'm controlling the friend, Ctrl+R, Ctrl+W, Alt... belong to their PC, not to this window
  ipcMain.on('set-driving', (e, on) => { if (fromApp(e)) win.webContents.setIgnoreMenuShortcuts(!!on); });
  win.webContents.on('did-start-loading', () => stop(false));
  win.webContents.on('render-process-gone', () => stop(false));
  win.on('closed', () => stop(false));
}

module.exports = { init, stopFromHere: () => stop(true) };
