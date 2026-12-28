'use strict';
// Remote control between the two apps. "Hosting" = the friend uses my PC; "driving" = I use theirs.
// Messages: ctl-ask {cur}, ctl-yes {fast}, ctl-no {why}, ctl-in {e: events, n: order}, ctl-cur {c: pointer shape}, ctl-end.
// Plain mouse moves go through a second channel that never resends, so a lost packet doesn't hold up
// the next ones. Clicks and keys stay on the reliable one.
const ctlUi = {
  btn: $('ctlBtn'), stop: $('ctlStop'), box: $('ctlRequest'), title: $('ctlTitle'),
  accept: $('ctlAccept'), reject: $('ctlReject'),
};

const POINTERS = ['default', 'text', 'wait', 'crosshair', 'nwse-resize', 'nesw-resize', 'ew-resize', 'ns-resize', 'move', 'not-allowed', 'pointer', 'progress', 'help', 'none'];

const remoteControl = {
  driving: false,
  hosting: false,
  waiting: false,    // I asked and the friend hasn't answered
  requested: false,  // the friend asked and I haven't answered
  keysOn: false,     // the last click was on the friend's screen, so the keyboard goes there too
  timer: null,
  autoShared: false, // the screen is being shared only because of the control, so both end together
  queue: [],
  fast: null,        // channel for the moves
  useFast: false,    // the friend's version listens to it
  seq: 0,            // order of everything I send
  seen: 0,           // newest order received, so late moves are dropped
  lastMove: null, resend: 0,
  friendDraws: false, // the friend's version draws the pointer itself, so mine can leave the picture

  // both sides open the same numbered channel, so nothing has to be negotiated
  openFast(c) {
    this.fast = null; this.useFast = false;
    try {
      const ch = c.peerConnection.createDataChannel('ctl-move', { negotiated: true, id: 200, ordered: false, maxRetransmits: 0 });
      ch.onmessage = (e) => { if (conn === c && linked()) this.onMove(e.data); };
      this.fast = ch;
    } catch (e) { console.warn('ctl-move', e); }
  },
  onMove(data) {
    if (!this.hosting) return;
    let m; try { m = JSON.parse(data); } catch (_) { return; }
    if (!Array.isArray(m) || !(m[0] > this.seen)) return;
    this.seen = m[0];
    window.tela.controlInput([['m', m[1], m[2]]]);
  },

  async onSignal(m) {
    if (m.t === 'ctl-ask') {
      if (this.hosting || this.requested) return;
      if (this.driving) return send({ t: 'ctl-no', why: 'Seu amigo já está controlando um PC. Um de cada vez.' });
      this.requested = true; this.friendDraws = !!m.cur;
      // a trusted friend who proved the password: main.js answers yes for the owner
      if (conn._trusted && await window.tela.access('control', codeOf(conn))) return;
      if (!this.requested) return;
      ctlUi.title.textContent = friendLabel;
      window.tela.promptOpen('control', friendLabel).then((where) => {
        if (where === 'window' && this.requested) ctlUi.box.classList.remove('hidden');
      });
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.answer(false), 60000);
    } else if (m.t === 'ctl-yes' && this.waiting) {
      clearTimeout(this.timer); this.waiting = false;
      this.setDriving(true); this.useFast = !!m.fast;
      toast('Controle liberado! Clique na tela do amigo para usar o teclado também.', 5000);
    } else if (m.t === 'ctl-no' && this.waiting) {
      clearTimeout(this.timer); this.waiting = false;
      toast(String(m.why || 'Seu amigo recusou o controle.').slice(0, 200), 5000);
    } else if (m.t === 'ctl-cur' && (this.driving || this.waiting)) {
      this.setPointer(m.c);
    } else if (m.t === 'ctl-in' && this.hosting) {
      if (m.n > this.seen) this.seen = m.n;
      window.tela.controlInput(m.e);
    } else if (m.t === 'ctl-end') {
      if (this.requested) this.closeRequest();
      if (this.hosting) { this.hosting = false; window.tela.controlStop(); this.endAutoShare(); toast('Seu amigo parou de controlar.'); }
      if (this.driving) { this.setDriving(false); toast('O amigo encerrou o controle.'); }
    }
    this.refresh();
  },

  // ----- my PC being controlled -----
  closeRequest() { clearTimeout(this.timer); this.requested = false; ctlUi.box.classList.add('hidden'); window.tela.promptClose('control'); },
  endAutoShare() { if (this.autoShared) { this.autoShared = false; stopCapture(true); } },
  async answer(ok) {
    if (!this.requested) return;
    this.closeRequest();
    if (!ok) return send({ t: 'ctl-no' });
    if (!linked()) return;
    const sharing = !!localStream && String(currentSourceId).startsWith('screen:');
    let source = currentSourceId;
    if (!sharing) {
      const screens = (await window.tela.listSources()).filter((s) => s.isScreen);
      const s = screens.find((x) => x.primary) || screens[0];
      if (!s) return send({ t: 'ctl-no', why: 'Não deu para mostrar a tela do amigo.' });
      source = s.id;
    }
    this.cut = false;
    const r = await window.tela.controlStart(source, friendLabel);
    if (r.ok) {
      // a capture only notices the hidden pointer when it starts, so hide first and then (re)start it
      const hidden = this.friendDraws && linked() && await window.tela.controlHideCursor();
      if ((hidden || !sharing) && linked() && !(await startCapture(source, true))) {
        window.tela.controlStop(); stopCapture(true);
        return send({ t: 'ctl-no', why: 'Não deu para mostrar a tela do amigo.' });
      }
      this.autoShared = !sharing;
    }
    if (r.ok && (this.cut || !linked())) { // cut here, or the friend is gone, in the meantime
      window.tela.controlStop(); this.endAutoShare();
      if (this.cut) this.suspendTrust();
      return send({ t: 'ctl-no' });
    }
    if (!r.ok) { toast('Não deu para liberar o controle: ' + r.error, 5000); return send({ t: 'ctl-no', why: 'Não deu para liberar o controle no PC do amigo.' }); }
    this.hosting = true; this.seen = 0;
    send({ t: 'ctl-yes', fast: !!this.fast });
  },
  // called by control.js when the pointer is back in this PC
  reopenCapture() { if (localStream && currentSourceId && !this.hosting) startCapture(currentSourceId, true); },
  // cutting the control also suspends the trusted entry for a while, or the friend could just start again
  suspendTrust() { if (conn && conn._trusted) { conn._trusted = false; window.tela.access('pause'); } },
  stopHosting() {
    if (this.requested) { this.closeRequest(); send({ t: 'ctl-no' }); }
    if (!this.hosting) return;
    this.hosting = false; this.suspendTrust();
    window.tela.controlStop();
    send({ t: 'ctl-end' });
    this.endAutoShare();
  },

  // ----- me controlling the friend's PC -----
  ask() {
    if (this.waiting) { this.waiting = false; clearTimeout(this.timer); send({ t: 'ctl-end' }); return this.refresh(); }
    if (this.hosting) return toast('Seu amigo está controlando o seu PC. Um de cada vez.');
    this.waiting = true;
    send({ t: 'ctl-ask', cur: 1 });
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.waiting = false; send({ t: 'ctl-end' }); this.refresh();
      toast('Seu amigo não respondeu. Ele precisa ter a versão 1.5.0 ou mais nova.', 5000);
    }, 65000);
    this.refresh();
  },
  setPointer(shape) { ui.remoteVideo.style.cursor = POINTERS.includes(shape) ? shape : ''; },
  setDriving(on) {
    if (!on) this.setPointer('');
    this.driving = on; this.keysOn = on; this.queue = []; this.lastMove = null; this.useFast = false;
    document.body.classList.toggle('driving', on);
    window.tela.setDriving(on);
    if (on && document.activeElement) document.activeElement.blur();
    this.refresh();
  },
  stopDriving() {
    if (!this.driving) return;
    this.setDriving(false);
    send({ t: 'ctl-end' });
  },
  onFriendStopped() { this.stopDriving(); this.refresh(); },
  endAll() {
    this.closeRequest(); this.waiting = false;
    if (this.hosting) { this.hosting = false; window.tela.controlStop(); }
    this.endAutoShare();
    if (this.driving) this.setDriving(false);
    this.refresh();
  },

  // only the last mouse position matters, so consecutive moves collapse into one
  push(ev) {
    const last = this.queue[this.queue.length - 1];
    if (ev[0] === 'm' && last && last[0] === 'm') this.queue.pop();
    this.queue.push(ev);
    if (ev[0] !== 'm') this.flush();
  },
  flush() {
    if (!this.driving) return;
    if (!this.queue.length) { if (this.resend > 0) { this.resend--; this.sendMove(); } return; }
    const only = this.queue.length === 1 && this.queue[0][0] === 'm' ? this.queue[0] : null;
    if (only && this.useFast && this.fast.readyState === 'open') {
      // when the mouse stops, the last position is repeated in case that packet was the one lost
      this.lastMove = JSON.stringify([++this.seq, only[1], only[2]]); this.resend = 4;
      this.sendMove();
    } else { this.lastMove = null; send({ t: 'ctl-in', e: this.queue, n: ++this.seq }); }
    this.queue = [];
  },
  sendMove() {
    if (!this.lastMove || this.fast.readyState !== 'open') return;
    try { this.fast.send(this.lastMove); } catch (_) {}
  },

  refresh() {
    ctlUi.btn.classList.toggle('hidden', !this.driving && !linked());
    ctlUi.btn.textContent = this.driving ? 'Parar de controlar' : this.waiting ? 'Cancelar pedido de controle' : 'Pedir controle';
    ctlUi.btn.className = (this.driving ? 'danger' : 'ghost') + (ctlUi.btn.classList.contains('hidden') ? ' hidden' : '');
  },
};

ctlUi.btn.onclick = () => (remoteControl.driving ? remoteControl.stopDriving() : remoteControl.ask());
ctlUi.stop.onclick = () => remoteControl.stopDriving();
ctlUi.accept.onclick = () => remoteControl.answer(true);
ctlUi.reject.onclick = () => remoteControl.answer(false);
window.tela.onControlCursor((c) => send({ t: 'ctl-cur', c }));
window.tela.onControlEnded(() => {
  if (!remoteControl.hosting) { remoteControl.cut = true; return; }
  remoteControl.hosting = false; remoteControl.suspendTrust();
  send({ t: 'ctl-end' });
  remoteControl.endAutoShare();
  toast('Controle encerrado. Seu amigo não mexe mais no seu PC.', 5000);
});
setInterval(() => remoteControl.refresh(), 500);
setInterval(() => remoteControl.flush(), 16);
// proof of life: without it the friend's PC releases every key and button
setInterval(() => { if (remoteControl.driving) { send({ t: 'ctl-in', e: [] }); remoteControl.sendMove(); } }, 500);

// position inside the picture, ignoring the black bars; null when on a bar
function videoPoint(e, clamp) {
  const v = ui.remoteVideo, r = v.getBoundingClientRect();
  if (!v.videoWidth) return null;
  const k = Math.min(r.width / v.videoWidth, r.height / v.videoHeight);
  const w = v.videoWidth * k, h = v.videoHeight * k;
  const x = (e.clientX - r.left - (r.width - w) / 2) / w, y = (e.clientY - r.top - (r.height - h) / 2) / h;
  if (!clamp && (x < 0 || y < 0 || x > 1 || y > 1)) return null;
  return [Math.min(1, Math.max(0, x)), Math.min(1, Math.max(0, y))];
}

const rv = ui.remoteVideo;
let heldButtons = new Set();
rv.addEventListener('pointermove', (e) => {
  if (!remoteControl.driving) return;
  const p = videoPoint(e, heldButtons.size > 0);
  if (p) remoteControl.push(['m', ...p]);
});
// mousedown/up (not pointerdown) because they fire for every button, even with another one held
rv.addEventListener('pointerdown', (e) => { if (remoteControl.driving) rv.setPointerCapture(e.pointerId); });
rv.addEventListener('mousedown', (e) => {
  if (!remoteControl.driving) return;
  e.preventDefault();
  if (document.activeElement) document.activeElement.blur();
  const p = videoPoint(e, false);
  if (!p) return;
  remoteControl.keysOn = true;
  heldButtons.add(e.button);
  remoteControl.push(['m', ...p]); remoteControl.push(['d', e.button]);
});
rv.addEventListener('mouseup', (e) => {
  if (!heldButtons.delete(e.button) || !remoteControl.driving) return;
  e.preventDefault();
  remoteControl.push(['m', ...videoPoint(e, true)]); remoteControl.push(['u', e.button]);
});
rv.addEventListener('contextmenu', (e) => { if (remoteControl.driving) e.preventDefault(); });
rv.addEventListener('wheel', (e) => {
  if (!remoteControl.driving) return;
  e.preventDefault();
  const k = e.deltaMode === 1 ? 40 : 1.2; // lines or pixels -> Windows wheel units (120 = one notch)
  remoteControl.push(['w', e.deltaX * k, -e.deltaY * k]);
}, { passive: false });
document.addEventListener('mousedown', (e) => { if (e.target !== rv) remoteControl.keysOn = false; }, true);

// capture phase, before the app's own shortcuts (Esc leaves full screen, for instance)
function onKey(e) {
  if (!remoteControl.driving || !remoteControl.keysOn) return;
  e.preventDefault(); e.stopImmediatePropagation();
  if (e.code) remoteControl.push([e.type === 'keydown' ? 'kd' : 'ku', e.code]);
}
window.addEventListener('keydown', onKey, true);
window.addEventListener('keyup', onKey, true);
window.addEventListener('blur', () => { heldButtons.clear(); if (remoteControl.driving) remoteControl.push(['r']); });
