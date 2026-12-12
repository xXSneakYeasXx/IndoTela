// Self-update for the portable .exe, using the repository's GitHub Releases.
//
// On start: ask GitHub for the latest release; if its version is newer, download the .exe next to the
// current one, check its SHA-256 against the digest GitHub publishes, then hand over to a small hidden
// PowerShell script that waits for this app to close, swaps the file and starts the new version.
const { app, net, ipcMain } = require('electron');
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const REPO = 'xXSneakYeasXx/IndoTela';
const ASSET = 'IndoTela-portable.exe';

let win = null;
let busy = false;          // connected to a friend or sharing: don't restart on our own
let ready = null;          // { version, file } once downloaded and verified
let applying = false;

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

async function check() {
  const exe = process.env.PORTABLE_EXECUTABLE_FILE; // set only when running from the portable .exe
  if (!app.isPackaged || !exe) return;

  const res = await net.fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
    headers: { 'User-Agent': 'IndoTela-updater', Accept: 'application/vnd.github+json' },
  });
  if (!res.ok) throw new Error('GitHub respondeu ' + res.status);
  const rel = await res.json();
  const version = String(rel.tag_name || '').replace(/^v/i, '');
  if (!/^\d+\.\d+\.\d+$/.test(version) || !newer(version, app.getVersion())) return;

  const asset = (rel.assets || []).find((a) => a.name === ASSET);
  const digest = asset && /^sha256:([0-9a-f]{64})$/i.exec(asset.digest || '');
  if (!asset || !digest) throw new Error('versão nova sem o arquivo ou sem a verificação SHA-256');

  const target = path.join(path.dirname(exe), `.${ASSET}.${version}.download`);
  send({ state: 'downloading', version, pct: 0 });
  await download(asset.browser_download_url, target, asset.size, digest[1].toLowerCase(), (pct) =>
    send({ state: 'downloading', version, pct }));

  ready = { version, file: target, exe };
  if (busy) send({ state: 'ready', version });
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

// Swap the .exe once this app (and the portable launcher holding the file) has closed.
function apply(relaunch) {
  if (!ready || applying) return;
  applying = true;
  const q = (s) => "'" + s.replace(/'/g, "''") + "'";
  const script = [
    `$new = ${q(ready.file)}; $old = ${q(ready.exe)}; $ok = $false`,
    'for ($i = 0; $i -lt 90 -and -not $ok; $i++) {',
    '  try { Move-Item -LiteralPath $new -Destination $old -Force -ErrorAction Stop; $ok = $true }',
    '  catch { Start-Sleep -Milliseconds 700 }',
    '}',
    'if (-not $ok) { Remove-Item -LiteralPath $new -Force -ErrorAction SilentlyContinue }',
    relaunch ? 'Start-Process -FilePath $old' : '',
  ].join('\n');
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-WindowStyle', 'Hidden', '-EncodedCommand', encoded], { detached: true, stdio: 'ignore', windowsHide: true });
  ps.unref();
  if (relaunch) app.quit();
}

function cleanupOldDownloads() {
  const exe = process.env.PORTABLE_EXECUTABLE_FILE;
  if (!exe) return;
  try {
    const dir = path.dirname(exe);
    for (const f of fs.readdirSync(dir)) {
      if (f.startsWith(`.${ASSET}.`) && f.endsWith('.download')) fs.rmSync(path.join(dir, f), { force: true });
    }
  } catch (_) {}
}

function init(mainWindow) {
  win = mainWindow;
  ipcMain.handle('app-version', () => app.getVersion());
  ipcMain.on('set-busy', (_e, b) => { busy = !!b; });
  ipcMain.handle('apply-update', () => apply(true));
  // an update downloaded while busy is installed when the app closes
  app.on('will-quit', () => { if (ready && !applying) apply(false); });

  win.webContents.once('did-finish-load', () => {
    cleanupOldDownloads();
    check().catch((e) => {
      console.warn('update check failed:', e.message);
      send({ state: 'error', message: e.message });
    });
  });
}

module.exports = { init };
