// Unattended access: a friend the owner marked as trusted gets in with a password, without anyone here
// clicking Permitir. Off by default.
//
// The friend's code alone proves nothing (anyone may use a free code on the public signaling server), so
// both are needed: the code must be on the trusted list AND the friend must know the password. The password
// never travels: this PC sends a random challenge and gets back an HMAC of it. The HMAC also covers the
// fingerprints of the encrypted connection, so nobody in the middle can pass it along.
const { app, ipcMain, safeStorage } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ROUNDS = 600000;
const MIN_PASSWORD = 8;
const MAX_FAILS = 5, LOCK_MS = 15 * 60000;
const PAUSE_MS = 10 * 60000; // after the owner cuts the control, the friend has to ask again
const CHALLENGE_MS = 90000;

const file = () => path.join(app.getPath('userData'), 'access.json');
const data = {
  enabled: false, salt: '', key: '', trusted: [], fails: 0, lockedUntil: 0, log: [],
  saved: {}, // passwords of friends' PCs that I chose to remember: code -> encrypted
};
let challenge = null;  // { code, nonce, until }, used once
let verified = null;   // code that proved the password in the current connection
let pausedUntil = 0;

const goodCode = (c) => typeof c === 'string' && /^[A-Z2-9]{6}$/.test(c);
const cleanName = (n) => String(n || '').slice(0, 40);
const seal = (text) => safeStorage.encryptString(text).toString('base64');
const unseal = (text) => safeStorage.decryptString(Buffer.from(text, 'base64'));

function load() {
  try {
    const s = JSON.parse(fs.readFileSync(file(), 'utf8'));
    for (const k of Object.keys(data)) if (typeof s[k] === typeof data[k] && Array.isArray(s[k]) === Array.isArray(data[k])) data[k] = s[k];
  } catch (_) {}
}
function save() {
  try { fs.writeFileSync(file(), JSON.stringify(data, null, 2)); } catch (e) { console.warn('access', e.message); }
}

const derive = (password, salt) => new Promise((resolve, reject) => crypto.pbkdf2(password.normalize('NFKC'), Buffer.from(salt, 'hex'), ROUNDS, 32, 'sha256',
  (err, key) => (err ? reject(err) : resolve(key))));
// guest = who is getting in, host = the PC being accessed
const prove = (key, m) => crypto.createHmac('sha256', key)
  .update(JSON.stringify(['indotela-access-1', m.salt, m.hostNonce, m.guestNonce, m.guest, m.host, m.binding])).digest('hex');

const isTrusted = (code) => data.trusted.some((t) => t.code === code);
const usable = (code) => data.enabled && !!data.key && isTrusted(code) && Date.now() >= data.lockedUntil && Date.now() >= pausedUntil;

function makeChallenge(code) {
  verified = null; challenge = null;
  if (!goodCode(code) || !usable(code)) return null;
  challenge = { code, nonce: crypto.randomBytes(32).toString('hex'), until: Date.now() + CHALLENGE_MS };
  return { salt: data.salt, nonce: challenge.nonce };
}

function check(m) {
  const c = challenge;
  challenge = null;
  if (!c || c.code !== m.guest || Date.now() > c.until || !usable(c.code) || !m.binding) return false;
  let ok = false;
  try {
    const want = Buffer.from(prove(Buffer.from(unseal(data.key), 'hex'), { ...m, salt: data.salt, hostNonce: c.nonce }), 'hex');
    const got = Buffer.from(String(m.proof), 'hex');
    ok = got.length === want.length && crypto.timingSafeEqual(got, want);
  } catch (e) { console.warn('access', e.message); }
  if (ok) {
    data.fails = 0; verified = c.code;
    data.log = [{ code: c.code, name: cleanName(m.name), at: Date.now() }, ...data.log].slice(0, 20);
  } else if (++data.fails >= MAX_FAILS) { data.fails = 0; data.lockedUntil = Date.now() + LOCK_MS; }
  save();
  return ok;
}

function init(win, { onEnter }) {
  load();
  const handle = (name, fn) => ipcMain.handle(name, (e, ...args) => (!win.isDestroyed() && e.sender === win.webContents ? fn(...args) : null));
  const state = () => ({
    enabled: data.enabled, hasPassword: !!data.key, trusted: data.trusted, log: data.log.slice(0, 5),
    locked: Date.now() < data.lockedUntil, minPassword: MIN_PASSWORD,
  });

  handle('access-get', state);
  handle('access-enable', (on) => { data.enabled = !!on; if (!on) verified = null; save(); return state(); });
  handle('access-password', async (password) => {
    if (typeof password !== 'string' || password.length < MIN_PASSWORD || !safeStorage.isEncryptionAvailable()) return null;
    const salt = crypto.randomBytes(16).toString('hex');
    const key = (await derive(password, salt)).toString('hex');
    data.salt = salt; data.key = seal(key); data.fails = 0; data.lockedUntil = 0; verified = null;
    save();
    return state();
  });
  handle('access-trust', (code, name, on) => {
    if (goodCode(code)) {
      data.trusted = data.trusted.filter((t) => t.code !== code);
      if (on) data.trusted.push({ code, name: cleanName(name) });
      else if (verified === code) verified = null;
      save();
    }
    return state();
  });

  // ----- this PC being accessed -----
  handle('access-challenge', makeChallenge);
  handle('access-verify', (m) => {
    const ok = !!m && typeof m === 'object' && check(m);
    if (ok) onEnter(cleanName(m.name) || m.guest);
    return { ok, retry: ok ? null : makeChallenge(m && m.guest) };
  });
  // the capture only starts on a user gesture, so the "yes" comes from here, and only for a proven friend
  handle('access-control', (code) => {
    if (!verified || verified !== code || !usable(code)) return false;
    win.webContents.executeJavaScript("onPromptAnswer('control', true)", true).catch(() => {});
    return true;
  });
  handle('access-pause', () => { if (verified) { verified = null; pausedUntil = Date.now() + PAUSE_MS; } });
  handle('access-left', () => { verified = null; challenge = null; });

  // ----- me getting into a friend's PC -----
  handle('access-saved', (code) => goodCode(code) && Object.hasOwn(data.saved, code));
  handle('access-forget', (code) => { delete data.saved[code]; save(); });
  handle('access-prove', async (m, password, remember) => {
    if (!m || !goodCode(m.host) || !/^[0-9a-f]{32}$/.test(m.salt) || !/^[0-9a-f]{64}$/.test(m.hostNonce) || !m.binding) return null;
    try {
      const pass = typeof password === 'string' && password ? password : unseal(data.saved[m.host]);
      const guestNonce = crypto.randomBytes(32).toString('hex');
      const proof = prove(await derive(pass, m.salt), { ...m, guestNonce });
      if (password && remember) { data.saved[m.host] = seal(password); save(); }
      return { proof, guestNonce };
    } catch (_) { return null; }
  });
}

module.exports = { init };
