// One mouse on the screen of who controls, instead of two.
//
// The capture always draws this PC's pointer into the picture, late by a whole round trip, and Electron has
// no way to leave it out. So while the friend controls, Windows' pointers are swapped for a transparent one
// (SetSystemCursor), and the friend's app shows its own pointer with the shape this PC reports. The person
// here sees a small arrow window that Windows keeps out of captures.
//
// Losing the pointer for good would be awful, so a second process waits for this one to end, for whatever
// reason, and puts the pointers back; a leftover marker file does the same on the next start.
const { app, BrowserWindow, screen } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const GUARD_ARG = '--indotela-cursor-guard=';
// Windows' standard pointers -> CSS names
const SHAPES = {
  32512: 'default', 32513: 'text', 32514: 'wait', 32515: 'crosshair', 32516: 'default', 32642: 'nwse-resize', 32643: 'nesw-resize',
  32644: 'ew-resize', 32645: 'ns-resize', 32646: 'move', 32648: 'not-allowed', 32649: 'pointer', 32650: 'progress', 32651: 'help',
};
const marker = () => path.join(app.getPath('userData'), 'cursor-hidden');

let api = null;
function win32() {
  if (api) return api;
  const koffi = require('koffi');
  const u = koffi.load('user32.dll'), k = koffi.load('kernel32.dll');
  api = {
    address: (p) => koffi.address(p),
    getInfo: u.func('int __stdcall GetCursorInfo(void *info)'),
    loadCursor: u.func('void * __stdcall LoadCursorW(void *instance, intptr_t name)'),
    createCursor: u.func('void * __stdcall CreateCursor(void *instance, int x, int y, int w, int h, void *andMask, void *xorMask)'),
    setSystemCursor: u.func('int __stdcall SetSystemCursor(void *cursor, uint32_t id)'),
    systemParameters: u.func('int __stdcall SystemParametersInfoW(uint32_t action, uint32_t param, void *data, uint32_t flags)'),
    openProcess: k.func('void * __stdcall OpenProcess(uint32_t access, int inherit, uint32_t pid)'),
    wait: k.func('uint32_t __stdcall WaitForSingleObject(void *handle, uint32_t ms)'),
  };
  return api;
}
const reload = () => win32().systemParameters(0x57, 0, null, 0); // SPI_SETCURSORS: the user's own pointers again

// The second process. It has no window and does nothing but wait. Returns true when this process is the guard.
function guard() {
  const arg = process.argv.find((a) => a.startsWith(GUARD_ARG));
  if (!arg) return false;
  try {
    const handle = win32().openProcess(0x100000, 0, Number(arg.slice(GUARD_ARG.length)) || 0); // SYNCHRONIZE
    if (handle) win32().wait(handle, 0xffffffff);
  } finally { reload(); app.exit(0); }
  return true;
}

let active = null; // { arrow, timer, child }

function hide(onShape) {
  if (active) return true;
  try {
    const w = win32();
    const names = new Map(Object.entries(SHAPES).map(([id, css]) => [String(w.address(w.loadCursor(null, Number(id)))), css]));
    fs.writeFileSync(marker(), '');
    const args = [...(app.isPackaged ? [] : [app.getAppPath()]), GUARD_ARG + process.pid];
    const child = spawn(process.execPath, args, { detached: true, stdio: 'ignore' });
    child.on('error', () => show()); // no guard, no hiding
    child.unref();
    active = { child, arrow: null, timer: null };

    for (const id of Object.keys(SHAPES)) {
      const blank = w.createCursor(null, 0, 0, 32, 32, Buffer.alloc(128, 0xff), Buffer.alloc(128));
      if (!blank || !w.setSystemCursor(blank, Number(id))) throw new Error('SetSystemCursor ' + id);
    }

    const size = { width: 40, height: 44 };
    const at = screen.getCursorScreenPoint();
    const arrow = active.arrow = new BrowserWindow({
      ...size, x: at.x, y: at.y, frame: false, transparent: true, hasShadow: false, resizable: false, focusable: false,
      skipTaskbar: true, show: false, alwaysOnTop: true, title: 'IndoTela mouse',
      webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
    });
    arrow.setAlwaysOnTop(true, 'screen-saver');
    arrow.setIgnoreMouseEvents(true);
    arrow.setContentProtection(true); // out of every capture
    arrow.loadFile(path.join(__dirname, 'renderer', 'mouse.html'));

    const info = Buffer.alloc(24);
    let last = '', lastX = null, lastY = null, visible = false, ready = false;
    arrow.once('ready-to-show', () => { ready = true; });
    active.timer = setInterval(() => {
      if (arrow.isDestroyed()) return;
      info.fill(0); info.writeUInt32LE(24, 0);
      if (!w.getInfo(info)) return;
      const cursor = info.readBigUInt64LE(8);
      // a program's own pointer isn't swapped: it still shows in the picture, so the friend's gets out of the way
      const own = (info.readUInt32LE(4) & 1) && cursor && !names.has(String(cursor));
      const shape = own ? 'none' : names.get(String(cursor)) || 'default';
      if (shape !== last) { last = shape; onShape(shape); }
      const p = screen.getCursorScreenPoint();
      if (p.x !== lastX || p.y !== lastY) { lastX = p.x; lastY = p.y; arrow.setBounds({ x: p.x, y: p.y, ...size }); }
      if (ready && visible === !!own) { visible = !own; if (visible) arrow.showInactive(); else arrow.hide(); }
    }, 16);
    return true;
  } catch (e) {
    console.warn('cursor', e.message);
    show();
    return false;
  }
}

function show() {
  if (!active) return false;
  const { arrow, timer, child } = active;
  active = null;
  clearInterval(timer);
  if (arrow && !arrow.isDestroyed()) arrow.destroy();
  const ok = reload();
  if (ok) { try { fs.rmSync(marker(), { force: true }); } catch (_) {} try { child.kill(); } catch (_) {} }
  return true;
}

// a previous run ended without putting the pointers back
function recover() { try { if (fs.existsSync(marker())) { reload(); fs.rmSync(marker(), { force: true }); } } catch (e) { console.warn('cursor', e.message); } }

module.exports = { guard, hide, show, recover, SHAPES };
