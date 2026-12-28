'use strict';
// Entering a friend's PC with a password instead of waiting for Permitir. The checks are in ../access.js.
// Messages: auth {salt, nonce, bad}, auth-try {proof, guestNonce}, auth-skip.
const authUi = { box: $('authAsk'), form: $('authForm'), text: $('authText'), pass: $('authPass'), remember: $('authRemember'), skip: $('authSkip'), go: $('authGo') };

const access = {
  asked: null, // the challenge being answered

  // both ends see the same pair of fingerprints, unless somebody is in the middle
  binding(c) {
    const pc = c.peerConnection;
    const fp = (d) => ((d && d.sdp.match(/^a=fingerprint:(\S+ \S+)/m)) || [])[1];
    const pair = [fp(pc.localDescription), fp(pc.remoteDescription)];
    return pair.every(Boolean) ? pair.map((x) => x.toUpperCase()).sort().join('|') : '';
  },
  left() { window.tela.access('left'); },
  closeAsk() { this.asked = null; authUi.pass.value = ''; authUi.box.classList.add('hidden'); },

  // ----- my PC being accessed: true when the friend was asked for the password -----
  async offer(c) {
    const ch = await window.tela.access('challenge', codeOf(c));
    if (!ch || conn !== c || !c.open) return false;
    c._auth = true;
    c.send({ t: 'auth', ...ch });
    return true;
  },

  async onSignal(m) {
    const c = conn;
    if (m.t === 'auth' && !accepted) return this.challenged(c, m);
    if (accepted || !c._auth) return;
    if (m.t === 'auth-skip') { c._auth = false; showRequest(c._friendName); return; }
    if (m.t !== 'auth-try') return;
    const r = await window.tela.access('verify', { guest: codeOf(c), host: myCode, name: c._friendName, guestNonce: String(m.guestNonce), proof: String(m.proof), binding: this.binding(c) });
    if (conn !== c || !c.open || accepted) return;
    if (r && r.ok) { c._auth = false; c._trusted = true; c.send({ t: 'accept', name: myName }); markLinked(c._friendName); return; }
    if (r && r.retry) { c.send({ t: 'auth', bad: true, ...r.retry }); return; }
    c._auth = false; showRequest(c._friendName); // too many wrong passwords: back to asking the owner
    c.send({ t: 'auth', blocked: true });
  },

  // ----- me getting into the friend's PC -----
  async challenged(c, m) {
    if (m.blocked) { this.closeAsk(); toast('Senha errada muitas vezes. Agora o seu amigo precisa permitir.', 6000); setStatus('Aguardando seu amigo permitir…', 'wait'); return; }
    this.asked = { c, salt: m.salt, nonce: m.nonce };
    const code = codeOf(c);
    if (m.bad) await window.tela.access('forget', code);
    else if (await window.tela.access('saved', code)) { setStatus('Entrando com a senha…', 'wait'); if (await this.reply('')) return; }
    if (!this.asked || conn !== c) return;
    authUi.text.textContent = m.bad ? 'Senha errada. Tente de novo.' : 'Este PC aceita entrar com senha, sem ninguém clicar em Permitir.';
    authUi.go.disabled = false; authUi.pass.value = '';
    authUi.box.classList.remove('hidden'); authUi.pass.focus();
    setStatus('Aguardando a senha…', 'wait');
  },
  async reply(password, remember) {
    const a = this.asked;
    if (!a || conn !== a.c) return false;
    const r = await window.tela.access('prove', { guest: myCode, host: codeOf(a.c), salt: String(a.salt), hostNonce: String(a.nonce), binding: this.binding(a.c) }, password, remember);
    if (!r || conn !== a.c || !a.c.open) return false;
    a.c.send({ t: 'auth-try', ...r });
    return true;
  },
};

authUi.form.onsubmit = async (e) => {
  e.preventDefault();
  if (!authUi.pass.value) return;
  authUi.go.disabled = true;
  if (!(await access.reply(authUi.pass.value, authUi.remember.checked))) { authUi.go.disabled = false; toast('Não deu para enviar a senha. Tente de novo.'); }
};
authUi.skip.onclick = () => {
  if (!conn || accepted) return;
  access.closeAsk(); conn.send({ t: 'auth-skip' });
  setStatus('Aguardando seu amigo permitir…', 'wait');
};
