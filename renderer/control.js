'use strict';
// Remote control between the two apps. "Hosting" = the friend uses my PC; "driving" = I use theirs.
// Messages: ctl-ask, ctl-yes, ctl-no {why}, ctl-in {e: events}, ctl-end.
const ctlUi = {
  btn: $('ctlBtn'), stop: $('ctlStop'), box: $('ctlRequest'), title: $('ctlTitle'),
  accept: $('ctlAccept'), reject: $('ctlReject'),
};

const remoteControl = {
  driving: false,
  hosting: false,
  waiting: false,    // I asked and the friend hasn't answered
  requested: false,  // the friend asked and I haven't answered
  keysOn: false,     // the last click was on the friend's screen, so the keyboard goes there too
  timer: null,
  autoShared: false, // the screen is being shared only because of the control, so both end together
  queue: [],

  async onSignal(m) {
    if (m.t === 'ctl-ask') {
      if (this.hosting || this.requested) return;
      if (this.driving) return send({ t: 'ctl-no', why: 'Seu amigo já está controlando um PC. Um de cada vez.' });
      this.requested = true;
      ctlUi.title.textContent = friendLabel;
      window.tela.promptOpen('control', friendLabel).then((where) => {
        if (where === 'window' && this.requested) ctlUi.box.classList.remove('hidden');
      });
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.answer(false), 60000);
    } else if (m.t === 'ctl-yes' && this.waiting) {
      clearTimeout(this.timer); this.waiting = false;
      this.setDriving(true);
      toast('Controle liberado! Clique na tela do amigo para usar o teclado também.', 5000);
    } else if (m.t === 'ctl-no' && this.waiting) {
      clearTimeout(this.timer); this.waiting = false;
      toast(String(m.why || 'Seu amigo recusou o controle.').slice(0, 200), 5000);
    } else if (m.t === 'ctl-in' && this.hosting) {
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
    if (!localStream || !String(currentSourceId).startsWith('screen:')) {
      const screens = (await window.tela.listSources()).filter((s) => s.isScreen);
      const s = screens.find((x) => x.primary) || screens[0];
      if (!s || (await startCapture(s.id)) === false || !linked()) {
        if (localStream) stopCapture(true);
        return send({ t: 'ctl-no', why: 'Não deu para mostrar a tela do amigo.' });
      }
      this.autoShared = true;
    }
    const r = await window.tela.controlStart(currentSourceId, friendLabel);
    if (r.ok && !linked()) return (window.tela.controlStop(), this.endAutoShare()); // gone in the meantime
    if (!r.ok) { this.endAutoShare(); toast('Não deu para liberar o controle: ' + r.error, 5000); return send({ t: 'ctl-no', why: 'Não deu para liberar o controle no PC do amigo.' }); }
    this.hosting = true;
    send({ t: 'ctl-yes' });
  },
  stopHosting() {
    if (this.requested) { this.closeRequest(); send({ t: 'ctl-no' }); }
    if (!this.hosting) return;
    this.hosting = false;
    window.tela.controlStop();
    send({ t: 'ctl-end' });
    this.endAutoShare();
  },

  // ----- me controlling the friend's PC -----
  ask() {
    if (this.waiting) { this.waiting = false; clearTimeout(this.timer); send({ t: 'ctl-end' }); return this.refresh(); }
    if (this.hosting) return toast('Seu amigo está controlando o seu PC. Um de cada vez.');
    this.waiting = true;
    send({ t: 'ctl-ask' });
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.waiting = false; send({ t: 'ctl-end' }); this.refresh();
      toast('Seu amigo não respondeu. Ele precisa ter a versão 1.5.0 ou mais nova.', 5000);
    }, 65000);
    this.refresh();
  },
  setDriving(on) {
    this.driving = on; this.keysOn = on; this.queue = [];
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
    if (!this.driving || !this.queue.length) return;
    send({ t: 'ctl-in', e: this.queue }); this.queue = [];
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
window.tela.onControlEnded(() => {
  if (!remoteControl.hosting) return;
  remoteControl.hosting = false;
  send({ t: 'ctl-end' });
  remoteControl.endAutoShare();
  toast('Controle encerrado. Seu amigo não mexe mais no seu PC.', 5000);
});
setInterval(() => remoteControl.refresh(), 500);
setInterval(() => remoteControl.flush(), 16);
// proof of life: without it the friend's PC releases every key and button
setInterval(() => { if (remoteControl.driving) send({ t: 'ctl-in', e: [] }); }, 500);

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
