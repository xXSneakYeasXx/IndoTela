// Self-update for the portable .exe, using the repository's GitHub Releases.
//
// On start and every 5 minutes: read latest.json from the latest release; if its version is newer, download the .exe next to
// the current one and check its SHA-256. Then the downloaded .exe is started in "swap mode": it waits for
// this app to close, copies itself over the old .exe and starts it. No scripts are involved (antivirus
// programs tend to block hidden PowerShell), and Windows does not let a running .exe be renamed.
//
// The installed copy downloads the installer instead and runs it silently. With administrator mode on, the
// file goes to a folder only administrators can write to, so no other program can swap it before it runs.
// Without it, Windows has to ask the user, so the update waits for a click.
const { app, net, ipcMain } = require('electron');
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const admin = require('./admin');

const REPO = 'xXSneakYeasXx/IndoTela';
const ASSET = 'IndoTela-portable.exe';
const SETUP_ASSET = 'IndoTela-instalador.exe';
const UPDATE_PREFIX = '.IndoTela-update-';
const SWAP_ARG = '--indotela-swap=';

let win = null;
let busy = false;          // connected to a friend or sharing: don't restart on our own
let ready = null;          // { version, file } once downloaded and verified
let applying = false;
let downloadingFile = null;
let isHidden = () => false; // in the background, near the clock
let notify = () => {};
let retryAt = 0;           // after a failed download, don't fetch 110 MB again every 5 minutes
const CHECK_EVERY = 5 * 60 * 1000, RETRY_DOWNLOAD = 60 * 60 * 1000;

function send(status) {
  if (win && !win.isDestroyed()) win.webContents.send('update-status', status);
}

function newer(a, b) {
  const pa = a.split('.').map(Number), pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  }
  return false;
}

const setupDir = () => (admin.isElevated() ? path.join(path.dirname(path.dirname(admin.HOME_EXE)), 'IndoTela-atualizacao') : path.join(app.getPath('userData'), 'atualizacao'));

async function check(periodic) {
  if (ready || downloadingFile || Date.now() < retryAt) return;
  const exe = process.env.PORTABLE_EXECUTABLE_FILE; // set only when running from the portable .exe
  const setup = admin.installed();
  if (!app.isPackaged || (!exe && !setup)) return;

  // latest.json is a release asset (made by scripts/latest-json.js). Release download links have no
  // rate limit, unlike the GitHub API (60 requests/hour per IP without login).
  const res = await net.fetch(`https://github.com/${REPO}/releases/latest/download/latest.json`, {
    cache: 'no-store',
    headers: { 'User-Agent': 'IndoTela-updater' },
  });
  if (!res.ok) throw new Error('GitHub respondeu ' + res.status);
  const info = await res.json();
  const version = String(info.version || '');
  if (!/^\d+\.\d+\.\d+$/.test(version) || !newer(version, app.getVersion())) return;
  const part = setup ? info.installer : info;
  if (!part) return;
  const sha256 = String(part.sha256 || '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error('latest.json sem a verificação SHA-256');

  if (setup) fs.mkdirSync(setupDir(), { recursive: true });
  const target = setup ? path.join(setupDir(), SETUP_ASSET) : path.join(path.dirname(exe), `${UPDATE_PREFIX}${version}.exe`);
  send({ state: 'downloading', version, pct: 0 });
  downloadingFile = target;
  retryAt = Date.now() + RETRY_DOWNLOAD;
  await download(`https://github.com/${REPO}/releases/download/v${version}/${setup ? SETUP_ASSET : ASSET}`, target, part.size,
    sha256, (pct) => send({ state: 'downloading', version, pct }));

  ready = { version, file: target, exe, setup, ask: setup && !admin.isElevated() };
  downloadingFile = null;
  if (ready.ask && isHidden()) notify('Atualização pronta', `IndoTela v${version}: clique com o botão direito neste ícone e escolha Instalar atualização.`);
  // hours after the start, never restart in front of the user
  if (busy || ready.ask || (periodic && !isHidden())) send({ state: 'ready', version, ask: ready.ask });
  else {
    send({ state: 'restarting', version });
    setTimeout(() => apply(true), 2500);
  }
}

async function download(url, file, size, sha256, onPct) {
  const res = await net.fetch(url, { headers: { 'User-Agent': 'IndoTela-updater' } });
  if (!res.ok || !res.body) throw new Error('download respondeu ' + res.status);
  const total = Number(res.headers.get('content-length')) || size || 0;
  const hash = crypto.createHash('sha256');
  const out = fs.createWriteStream(file);
  let got = 0, lastPct = -1;
  try {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      hash.update(value);
      got += value.length;
      if (!out.write(value)) await new Promise((r) => out.once('drain', r));
      const pct = total ? Math.floor((got / total) * 100) : 0;
      if (pct !== lastPct) { lastPct = pct; onPct(pct); }
    }
    await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve())));
  } catch (e) {
    out.destroy();
    fs.rmSync(file, { force: true });
    throw e;
  }
  if (hash.digest('hex') !== sha256) {
    fs.rmSync(file, { force: true });
    throw new Error('arquivo baixado não confere com o SHA-256 publicado');
  }
}

// Start the downloaded .exe in swap mode; it replaces this .exe once this app has closed.
function apply(relaunch) {
  if (!ready || applying || (ready.ask && !relaunch)) return;
  applying = true;
  if (ready.setup) return applySetup(relaunch);
  const args = [SWAP_ARG + ready.exe];
  if (!relaunch) args.push('--indotela-no-start');
  else if (isHidden()) args.push('--hidden'); // stay in the background after the update
  const child = spawn(ready.file, args, { detached: true, stdio: 'ignore' });
  child.unref();
  if (relaunch) app.quit();
}

async function applySetup(relaunch) {
  const args = ['--updated', '/S', ...(relaunch ? ['--force-run'] : [])];
  if (relaunch) admin.leaveNote(isHidden());
  if (ready.ask) {
    if (await admin.runElevated(ready.file, args, false) !== 0) { applying = false; admin.takeNote(); return; } // not authorized
  } else spawn(ready.file, args, { detached: true, stdio: 'ignore' }).unref();
  if (relaunch) app.quit();
}

// Called first thing by main.js. Returns true when this process was started to do a swap, in which
// case main.js opens no window: we wait for the old .exe to be released, copy ourselves over it,
// start it and exit.
function handleSwapMode() {
  const arg = process.argv.find((a) => a.startsWith(SWAP_ARG));
  if (!arg) return false;
  const oldExe = arg.slice(SWAP_ARG.length);
  const self = process.env.PORTABLE_EXECUTABLE_FILE;
  const start = !process.argv.includes('--indotela-no-start');
  app.whenReady().then(async () => {
    let ok = false;
    if (self && path.basename(self).startsWith(UPDATE_PREFIX) && path.extname(oldExe).toLowerCase() === '.exe') {
      for (let i = 0; i < 120 && !ok; i++) {
        try { fs.copyFileSync(self, oldExe); ok = true; } // fails while the old app still holds the file
        catch (_) { await new Promise((r) => setTimeout(r, 500)); }
      }
    }
    if (start) spawn(oldExe, process.argv.includes('--hidden') ? ['--hidden'] : [], { detached: true, stdio: 'ignore' }).unref();
    app.exit(ok ? 0 : 1);
  });
  return true;
}

function cleanupOldDownloads() {
  if (admin.installed() && !downloadingFile && !ready) { try { fs.rmSync(setupDir(), { recursive: true, force: true }); } catch (_) {} return; }
  const exe = process.env.PORTABLE_EXECUTABLE_FILE;
  if (!exe) return;
  try {
    const dir = path.dirname(exe);
    for (const f of fs.readdirSync(dir)) {
      const leftover = (f.startsWith(UPDATE_PREFIX) && f.endsWith('.exe'))
        || (f.startsWith(`.${ASSET}.`) && f.endsWith('.download'));
      if (leftover && path.join(dir, f) !== downloadingFile && !(ready && path.join(dir, f) === ready.file)) fs.rmSync(path.join(dir, f), { force: true });
    }
  } catch (_) {}
}

function init(mainWindow, options) {
  win = mainWindow; isHidden = options.isHidden; notify = options.notify;
  ipcMain.handle('app-version', () => app.getVersion());
  ipcMain.on('set-busy', (_e, b) => { busy = !!b; });
  ipcMain.handle('apply-update', () => apply(true));
  // an update downloaded while busy is installed when the app closes
  app.on('will-quit', () => { if (ready && !applying) apply(false); });

  win.webContents.once('did-finish-load', () => {
    // the swap helper may still be closing right after an update, so tidy up a bit later
    setTimeout(cleanupOldDownloads, 15000);
    const run = (periodic) => check(periodic).catch((e) => {
      downloadingFile = null;
      console.warn('update check failed:', e.message);
      send({ state: 'error', message: e.message });
    });
    run(false);
    // the app may stay open for days in the background
    setInterval(() => run(true), CHECK_EVERY);
    setInterval(() => { if (ready && !ready.ask && !busy && isHidden()) apply(true); }, 60 * 1000);
  });
}

module.exports = { init, handleSwapMode, isBusy: () => busy, pending: () => (ready && !applying ? ready.version : null), install: () => apply(true) };
