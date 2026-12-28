// Installed copy (Arquivos de Programas) and administrator mode.
//
// Windows ignores a normal program that clicks on an administrator's window, so to help with those the app
// itself has to run as administrator. The option creates one scheduled task (one UAC question, the only one)
// that opens the installed app with full rights; from then on a normal start just hands over to that task.
// Never offered for the portable .exe: any program could replace that file and be started as administrator.
const { app, ipcMain, shell } = require('electron');
const { execFile, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SYS = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
const POWERSHELL = path.join(SYS, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const SCHTASKS = path.join(SYS, 'schtasks.exe');
const profile = process.env.TELA_PROFILE || (process.argv.find((a) => a.startsWith('--indotela-profile=')) || '').split('=')[1] || '';
const TASK = 'IndoTela' + (/^\w+$/.test(profile) ? '-' + profile : ''); // test copies get a task of their own
const TASK_ARG = '--admin-task', SETUP_ARG = '--admin-setup=';
const HOME_EXE = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'IndoTela', 'IndoTela.exe');

const installed = () => app.isPackaged && process.execPath.toLowerCase() === HOME_EXE.toLowerCase();
let elevated = null;
function isElevated() {
  if (elevated === null) {
    try { elevated = !!require('koffi').load('shell32.dll').func('int __stdcall IsUserAnAdmin()')(); }
    catch (e) { console.warn('IsUserAnAdmin', e.message); elevated = false; }
  }
  return elevated;
}

// PowerShell gets the script encoded (no quoting traps) and the default module folder only
const psArgs = (script) => ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from("$ProgressPreference='SilentlyContinue';" + script, 'utf16le').toString('base64')];
const psOpts = { windowsHide: true, env: { ...process.env, PSModulePath: path.join(SYS, 'WindowsPowerShell', 'v1.0', 'Modules') } };
const q = (s) => `'${String(s).replace(/['\u2018-\u201b]/g, '$&$&')}'`;
const me = () => { const u = os.userInfo().username; return `${process.env.USERDOMAIN || os.hostname()}\\${u}`; };

// ----- small note for the next start: should the window stay hidden? -----
const noteFile = () => path.join(app.getPath('userData'), 'reopen.json');
function leaveNote(hidden) { try { fs.writeFileSync(noteFile(), JSON.stringify({ hidden: !!hidden, at: Date.now() })); } catch (_) {} }
function takeNote() {
  try {
    const n = JSON.parse(fs.readFileSync(noteFile(), 'utf8'));
    fs.rmSync(noteFile(), { force: true });
    return n.hidden === true && Math.abs(Date.now() - n.at) < 5 * 60000;
  } catch (_) { return false; }
}

const uacOff = () => /EnableLUA\s+REG_DWORD\s+0x0\b/.test(String(spawnSync(path.join(SYS, 'reg.exe'), ['query', 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System', '/v', 'EnableLUA'], { windowsHide: true }).stdout));
const hasTask = () => spawnSync(SCHTASKS, ['/query', '/tn', TASK], { windowsHide: true }).status === 0;

// Runs already elevated and without a window. Exit codes: 0 ok, 3 another user's administrator password, 1 failed
function setup(what) {
  const forUser = Buffer.from((process.argv.find((a) => a.startsWith('--for=')) || '').slice(6), 'base64').toString('utf8');
  if (!isElevated() || !installed()) return 1;
  if (what === 'off') return spawnSync(SCHTASKS, ['/delete', '/tn', TASK, '/f'], { windowsHide: true }).status === 0 || !hasTask() ? 0 : 1;
  if (forUser.toLowerCase() !== me().toLowerCase()) return 3;
  const args = TASK_ARG + (TASK === 'IndoTela' ? '' : ' --indotela-profile=' + profile);
  const r = spawnSync(POWERSHELL, psArgs(`$ErrorActionPreference='Stop';
    $a = New-ScheduledTaskAction -Execute ${q(HOME_EXE)} -Argument ${q(args)}
    $p = New-ScheduledTaskPrincipal -UserId ${q(forUser)} -LogonType Interactive -RunLevel Highest
    $s = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances Parallel -Priority 4
    Register-ScheduledTask -TaskName ${q(TASK)} -Action $a -Principal $p -Settings $s -Force | Out-Null`), psOpts);
  return r.status === 0 && hasTask() ? 0 : 1;
}

// Called by main.js before anything else opens. Returns true when this process has nothing more to do.
function early({ adminMode, hiddenArg }) {
  const arg = process.argv.find((a) => a.startsWith(SETUP_ARG));
  if (arg) { app.exit(setup(arg.slice(SETUP_ARG.length))); return true; }
  // TASK_ARG means the task was already used: never hand over twice, even if Windows gave no extra rights
  if (!app.isPackaged || !adminMode || process.argv.includes(TASK_ARG) || isElevated()) return false;
  const hidden = takeNote() || process.argv.includes(hiddenArg);
  leaveNote(hidden);
  if (spawnSync(SCHTASKS, ['/run', '/tn', TASK], { windowsHide: true }).status === 0) { app.exit(0); return true; }
  return false; // task removed: open normally
}

// Start a program that asks for administrator rights. Resolves to its exit code (0 right away without wait).
function runElevated(exe, args, wait) {
  const script = `try { $p = Start-Process -FilePath ${q(exe)} -ArgumentList ${args.map(q).join(',')} -Verb RunAs -PassThru ${wait ? '-Wait' : ''}; exit ${wait ? '$p.ExitCode' : '0'} } catch { exit 1223 }`;
  return new Promise((resolve) => execFile(POWERSHELL, psArgs(script), psOpts, (err) => resolve(err ? (typeof err.code === 'number' ? err.code : 1) : 0)));
}

function init(win, { background }) {
  const state = (error) => ({
    installed: installed(), elevated: isElevated(), on: background.get('adminMode'),
    always: isElevated() && uacOff(), error: error || '',
  });
  ipcMain.handle('admin-get', () => state());
  ipcMain.handle('admin-set', async (e, on) => {
    if (e.sender !== win.webContents || !installed()) return state();
    const code = await runElevated(HOME_EXE, [SETUP_ARG + (on ? 'on' : 'off'), '--for=' + Buffer.from(me()).toString('base64'), ...(TASK === 'IndoTela' ? [] : ['--indotela-profile=' + profile])], true);
    if (code !== 0) {
      return state(code === 1223 ? 'O Windows não recebeu a autorização. Nada mudou.'
        : code === 3 ? 'Isso só funciona quando a sua conta do Windows é administradora.' : 'O Windows não deixou mudar essa opção.');
    }
    background.set('adminMode', !!on);
    if (on && !isElevated()) { app.relaunch({ args: [] }); setTimeout(() => background.quit(), 1500); } // comes back through the task
    return state();
  });
  ipcMain.handle('open-downloads', () => shell.openExternal('https://github.com/xXSneakYeasXx/IndoTela/releases/latest'));
}

module.exports = { init, early, installed, isElevated, runElevated, leaveNote, takeNote, profile, HOME_EXE };
