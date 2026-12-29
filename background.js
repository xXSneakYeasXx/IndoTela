// Settings kept by the main process, the tray icon, start with Windows and the small request window.
const { app, BrowserWindow, Menu, Tray, ipcMain, nativeImage, screen, shell } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const admin = require('./admin');

const HIDDEN_ARG = '--hidden'; // started by Windows, or restarted by an update while in the background
const cfg = { startWithWindows: false, background: true, silentAllow: false, adminMode: false, trayHintShown: false };
const cfgFile = () => path.join(app.getPath('userData'), 'config.json');

let win = null;
let tray = null;
let quitting = false;
let hiddenForControl = false;
let page = { sharing: false, source: null, sendSound: true, hearSound: true, linked: false }; // told by renderer/app.js
const prompts = new Map(); // 'connect' | 'control' -> BrowserWindow

const alive = () => win && !win.isDestroyed();
const isHidden = () => !alive() || !win.isVisible() || win.isMinimized();

function load() {
  try {
    const saved = JSON.parse(fs.readFileSync(cfgFile(), 'utf8'));
    for (const k of Object.keys(cfg)) if (typeof saved[k] === 'boolean') cfg[k] = saved[k];
  } catch (_) {}
}
function save() {
  try { fs.writeFileSync(cfgFile(), JSON.stringify(cfg, null, 2)); } catch (e) { console.warn('config', e.message); }
}

// The portable .exe is what Windows must start, not the unpacked copy in %TEMP%. Written again on every
// start, so it stays right if the file is moved and opened from the new place. The installed copy wins.
const loginExe = () => {
  if (!app.isPackaged) return null;
  if (admin.installed() || (process.env.PORTABLE_EXECUTABLE_FILE && fs.existsSync(admin.HOME_EXE))) return admin.HOME_EXE;
  return process.env.PORTABLE_EXECUTABLE_FILE || null;
};
function applyLoginItem(force) {
  const exe = loginExe();
  if (!exe || (!cfg.startWithWindows && !force)) return;
  app.setLoginItemSettings({ openAtLogin: cfg.startWithWindows, name: 'IndoTela' + (admin.profile ? '-' + admin.profile : ''), path: `"${exe}"`, args: [HIDDEN_ARG] });
}

function showWindow() {
  if (!alive()) return;
  hiddenForControl = false;
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
}
function toTray() {
  if (win.isFullScreen()) win.setFullScreen(false);
  win.hide();
  if (!cfg.trayHintShown && tray) {
    cfg.trayHintShown = true; save();
    tray.displayBalloon({ title: 'IndoTela continua aberto', content: 'Ele fica aqui perto do relógio. Para fechar de vez, clique com o botão direito e escolha Sair.' });
  }
}

// The app's window would sit in front of what the friend wants to click, so it steps aside.
function stepAside() {
  if (isHidden()) return;
  hiddenForControl = true;
  if (win.isFullScreen()) win.setFullScreen(false);
  if (cfg.background) win.hide(); else win.minimize();
}
function stepBack() {
  if (hiddenForControl && alive()) { if (win.isMinimized()) win.restore(); win.showInactive(); }
  hiddenForControl = false;
}

function closePrompt(kind) {
  const p = prompts.get(kind);
  prompts.delete(kind);
  if (p && !p.isDestroyed()) p.destroy();
}
function answer(kind, ok) {
  closePrompt(kind);
  // run as a user gesture: Permitir may have to start the screen capture
  if (alive()) win.webContents.executeJavaScript(`onPromptAnswer(${JSON.stringify(kind)}, ${ok === true})`, true).catch(() => {});
}
// Returns 'window' when the app's own dialog should be used, 'popup' when only the small window appears.
function openPrompt(kind, name) {
  if (kind !== 'connect' && kind !== 'control') return 'window';
  if (!cfg.silentAllow) { showWindow(); win.flashFrame(true); return 'window'; }
  closePrompt(kind);
  const area = screen.getPrimaryDisplay().workArea, width = 380, height = 196;
  const p = new BrowserWindow({
    width, height, x: area.x + area.width - width - 16, y: area.y + area.height - height - 16,
    frame: false, resizable: false, minimizable: false, maximizable: false, skipTaskbar: true, show: false,
    alwaysOnTop: true, title: 'IndoTela pedido', backgroundColor: '#161a21',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  prompts.set(kind, p);
  p.setAlwaysOnTop(true, 'screen-saver');
  p.loadFile(path.join(__dirname, 'renderer', 'prompt.html'), { query: { kind, name: String(name || 'Alguém').slice(0, 60) } });
  p.once('ready-to-show', () => { if (!p.isDestroyed()) { p.showInactive(); shell.beep(); } });
  p.on('closed', () => { if (prompts.get(kind) === p) answer(kind, false); });
  return 'popup';
}

function notify(title, content) { if (tray && !tray.isDestroyed()) tray.displayBalloon({ title, content }); }
function quit() { quitting = true; app.quit(); }

// ---------- Tray menu ----------
// Runs trayAction() of renderer/app.js, as a user gesture because it may start the screen capture.
async function act(what, value) {
  if (!alive()) return;
  const problem = await win.webContents.executeJavaScript(`trayAction(${JSON.stringify(what)}, ${JSON.stringify(value === undefined ? null : value)})`, true).catch((e) => e.message);
  if (problem) notify('IndoTela', problem);
}
// Built on every right click, so it always shows the current state.
function buildMenu({ screens, stopControl, updater }) {
  const list = screens(), other = page.sharing && !list.some((s) => s.id === page.source);
  const update = updater.pending();
  return Menu.buildFromTemplate([
    ...(update ? [{ label: `Instalar atualização v${update}`, click: () => updater.install() }, { type: 'separator' }] : []),
    { label: 'Abrir IndoTela', click: showWindow },
    { type: 'separator' },
    {
      label: page.sharing ? 'Trocar a tela compartilhada' : 'Compartilhar minha tela',
      submenu: [
        ...list.map((s) => ({ label: s.label.replace(/&/g, '&&'), type: 'checkbox', checked: page.sharing && page.source === s.id, click: () => act('share', s.id) })),
        { type: 'separator' },
        { label: 'Uma janela…', type: 'checkbox', checked: other, click: () => { showWindow(); act('picker'); } },
      ],
    },
    { label: 'Parar de compartilhar', enabled: page.sharing, click: () => act('stop') },
    { type: 'separator' },
    { label: 'Enviar o som do meu PC', type: 'checkbox', checked: page.sendSound, click: () => act('sendSound', !page.sendSound) },
    { label: 'Ouvir o som do amigo', type: 'checkbox', checked: page.hearSound, click: () => act('hearSound', !page.hearSound) },
    { type: 'separator' },
    { label: 'Parar controle remoto', click: () => stopControl() },
    { label: 'Configurações', click: () => { showWindow(); win.webContents.send('open-settings'); } },
    { type: 'separator' },
    { label: 'Sair', click: quit },
  ]);
}
let menu = null; // kept while open

function init(mainWindow, { hidden, stopControl, isBusy, screens, updater }) {
  win = mainWindow;
  applyLoginItem();

  const icon = nativeImage.createFromPath(path.join(__dirname, 'icones', 'icone-oficial.png')).resize({ width: 32, height: 32 });
  tray = new Tray(icon);
  tray.setToolTip('IndoTela');
  module.exports.menu = () => buildMenu({ screens, stopControl, updater });
  tray.on('right-click', () => { menu = module.exports.menu(); tray.popUpContextMenu(menu); });
  tray.on('click', showWindow);

  if (!hidden) win.once('ready-to-show', () => win.show());
  win.on('close', (e) => { if (!quitting && cfg.background) { e.preventDefault(); toTray(); } });
  win.on('minimize', () => { if (cfg.background && !hiddenForControl) toTray(); });
  win.on('leave-full-screen', () => { if (alive()) win.webContents.send('left-fullscreen'); });
  win.on('query-session-end', () => { quitting = true; }); // Windows is shutting down
  win.on('session-end', () => { quitting = true; });
  win.on('closed', () => { for (const k of [...prompts.keys()]) closePrompt(k); app.quit(); });
  app.on('before-quit', () => { quitting = true; });
  app.on('second-instance', (_e, argv, _dir, other) => {
    // the installed copy was opened while the portable one is running: give it the place
    if (other && other.installed && !admin.installed() && !isBusy() && fs.existsSync(admin.HOME_EXE)) {
      app.releaseSingleInstanceLock();
      spawn(admin.HOME_EXE, argv.includes(HIDDEN_ARG) ? [HIDDEN_ARG] : [], { detached: true, stdio: 'ignore' }).unref();
      return quit();
    }
    if (!argv.includes(HIDDEN_ARG)) showWindow();
  });

  const fromApp = (e) => alive() && e.sender === win.webContents;
  const publicCfg = () => ({ ...cfg, canStartWithWindows: !!loginExe() });
  ipcMain.on('tray-state', (e, s) => {
    if (!fromApp(e)) return;
    page = s;
    tray.setToolTip('IndoTela' + (s.sharing ? ': compartilhando sua tela' : s.linked ? ': conectado' : ''));
  });
  ipcMain.handle('config-get', publicCfg);
  ipcMain.handle('config-set', (e, key, value) => {
    if (fromApp(e) && ['startWithWindows', 'background', 'silentAllow'].includes(key)) {
      cfg[key] = !!value; save();
      if (key === 'startWithWindows') applyLoginItem(true);
    }
    return publicCfg();
  });
  ipcMain.handle('prompt-open', (e, kind, name) => (fromApp(e) ? openPrompt(kind, name) : 'window'));
  ipcMain.on('prompt-close', (e, kind) => { if (fromApp(e)) closePrompt(kind); });
  ipcMain.on('prompt-answer', (e, ok) => {
    for (const [kind, p] of prompts) if (!p.isDestroyed() && p.webContents === e.sender) return answer(kind, ok);
  });
}

module.exports = {
  HIDDEN_ARG, load, init, quit, notify, get: (k) => cfg[k], set: (k, v) => { cfg[k] = v; save(); },
  isHidden, stepAside, stepBack, isSilent: () => cfg.silentAllow,
};
