'use strict';

// ---------- Config ----------
const ICE = {
  iceServers: [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] },
    // the relay (TURN) server is added at startup from turn-config.json, see main.js
  ],
  bundlePolicy: 'max-bundle',
};
const ID_PREFIX = 'indotela-v1-';
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const $ = (id) => document.getElementById(id);
const ui = {
  myCode: $('myCode'), copyCode: $('copyCode'), friendCode: $('friendCode'),
  connectBtn: $('connectBtn'), disconnectBtn: $('disconnectBtn'), status: $('status'),
  shareBtn: $('shareBtn'), stopBtn: $('stopBtn'), pipBtn: $('pipBtn'), pipHide: $('pipHide'),
  mode: $('mode'), bitrate: $('bitrate'), resolution: $('resolution'), codec: $('codec'), audio: $('audio'),
  remoteVideo: $('remoteVideo'), remotePlaceholder: $('remotePlaceholder'), remoteStats: $('remoteStats'),
  localWrap: $('localWrap'), localVideo: $('localVideo'), localStats: $('localStats'),
  muteBtn: $('muteBtn'), volume: $('volume'), fsBtn: $('fsBtn'),
  picker: $('picker'), screens: $('screens'), windows: $('windows'), pickerClose: $('pickerClose'),
  toast: $('toast'),
  recentBtn: $('recentBtn'), recentPanel: $('recentPanel'), recentList: $('recentList'),
  request: $('request'), requestTitle: $('requestTitle'), acceptBtn: $('acceptBtn'), rejectBtn: $('rejectBtn'),
};

// ---------- Settings (persisted) ----------
const settings = Object.assign(
  { mode: 'both', bitrate: '15000', resolution: '1080', codec: 'H264', audio: true },
  JSON.parse(localStorage.getItem('settings') || '{}')
);
for (const k of ['mode', 'bitrate', 'resolution', 'codec']) ui[k].value = settings[k];
ui.audio.checked = settings.audio;
function saveSettings() {
  settings.mode = ui.mode.value; settings.bitrate = ui.bitrate.value;
  settings.resolution = ui.resolution.value; settings.codec = ui.codec.value; settings.audio = ui.audio.checked;
  localStorage.setItem('settings', JSON.stringify(settings));
}

// ---------- Helpers ----------
let toastTimer;
function toast(msg, ms = 3500) {
  ui.toast.textContent = msg; ui.toast.classList.remove('hidden');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => ui.toast.classList.add('hidden'), ms);
}
function setStatus(text, cls) { ui.status.textContent = text; ui.status.className = 'pill ' + cls; }
function randomCode() {
  const a = new Uint32Array(6); crypto.getRandomValues(a);
  return Array.from(a, (n) => CODE_CHARS[n % CODE_CHARS.length]).join('');
}
const toPeerId = (code) => ID_PREFIX + code.toLowerCase();

// ---------- State ----------
let peer = null;
let myCode = localStorage.getItem('myCode') || randomCode();
let conn = null;          // PeerJS DataConnection used only for signaling
let accepted = false;     // the friend allowed the connection (or I allowed theirs)
let myName = '';          // shown to the friend in the request and in their recent list
const linked = () => !!(conn && conn.open && accepted);
let localStream = null;   // my captured screen
let currentSourceId = null; // what I'm sharing, so settings can be reapplied without the picker
let pcOut = null;         // my screen -> friend
let pcIn = null;          // friend's screen -> me
let outQueue = [], inQueue = []; // ICE candidates that arrived early

// ---------- Signaling server (PeerJS) ----------
let idRetries = 0;
function startPeer() {
  ui.myCode.textContent = myCode;
  setStatus('Conectando ao servidor…', 'wait');
  peer = new Peer(toPeerId(myCode), { debug: 1, config: ICE });

  peer.on('open', () => {
    localStorage.setItem('myCode', myCode); idRetries = 0;
    syncStatus();
  });
  peer.on('connection', (c) => {
    if (conn) { c.on('open', () => { c.send({ t: 'busy' }); setTimeout(() => c.close(), 500); }); return; }
    attachConn(c);
  });
  peer.on('disconnected', () => {
    if (!peer.destroyed) setTimeout(() => !peer.destroyed && peer.reconnect(), 2000);
  });
  peer.on('error', (err) => {
    console.warn('peer error', err.type, err);
    if (err.type === 'unavailable-id') {
      // usually this same app's previous session, still closing (restart after an update): friends have this
      // code saved, so insist before giving it up
      peer.destroy();
      if (idRetries++ < 5) setTimeout(startPeer, 3000);
      else { idRetries = 0; myCode = randomCode(); startPeer(); }
    } else if (err.type === 'peer-unavailable') {
      setStatus('Código não encontrado', 'err');
      toast('Não achei esse código. Confira se o app do seu amigo está aberto.');
      resetConnectUi();
    } else if (['network', 'server-error', 'socket-error', 'socket-closed'].includes(err.type)) {
      // once linked, the video goes PC to PC and doesn't need this server: reconnect quietly
      if (!linked()) setStatus('Sem conexão com o servidor, tentando de novo…', 'err');
      setTimeout(() => { if (peer.disconnected && !peer.destroyed) peer.reconnect(); }, 3000);
    }
  });
}

// ---------- Status sync ----------
// Every few seconds the pill is rebuilt from the real state, and the two apps ping each other,
// so a dropped signaling socket or a brief hiccup never leaves a stale "connection lost" message.
let friendLabel = '';
let lastHeard = 0;
function syncStatus() {
  if (linked()) {
    const silent = Date.now() - lastHeard > 15000;
    if (silent) setStatus('Conexão instável com ' + friendLabel + '…', 'wait');
    else setStatus('Conectado com ' + friendLabel, 'on');
    return;
  }
  if (conn) return; // calling / waiting for permission: that flow owns the message
  if (!peer || peer.destroyed) return;
  if (peer.open) {
    if (!/^(Amigo|Pedido|Código|Seu amigo)/.test(ui.status.textContent)) setStatus('Pronto: aguardando amigo', 'off');
  } else setStatus('Sem conexão com o servidor, tentando de novo…', 'err');
}
setInterval(() => {
  if (linked()) { try { conn.send({ t: 'ping' }); } catch (_) {} }
  // no internet yet when Windows started: PeerJS gives up for good, so start over
  if (peer && peer.destroyed && !conn && !idRetries) startPeer();
  if (peer && !peer.destroyed && peer.disconnected) { try { peer.reconnect(); } catch (_) {} }
  syncStatus();
}, 5000);

const codeOf = (c) => c.peer.slice(ID_PREFIX.length).toUpperCase();

// Outgoing: I send "hello" and wait for the friend to click Permitir.
// Incoming: nothing happens until their "hello" arrives and I answer the request.
function attachConn(c, outgoing) {
  conn = c; accepted = false;
  setStatus(outgoing ? 'Chamando o amigo…' : 'Pedido de conexão…', 'wait');
  c.on('open', () => {
    if (!outgoing) return;
    c.send({ t: 'hello', name: myName, auth: 1 });
    setStatus('Aguardando seu amigo permitir…', 'wait');
  });
  c.on('data', onSignal);
  c.on('close', () => { if (conn === c) onFriendGone(); });
  c.on('error', (e) => console.warn('conn error', e));
}

function markLinked(name) {
  accepted = true; access.closeAsk();
  remoteControl.openFast(conn);
  const code = codeOf(conn);
  const known = loadRecent().find((r) => r.code === code);
  const label = (known && known.alias) || name || code;
  friendLabel = label; lastHeard = Date.now();
  setStatus('Conectado com ' + label, 'on');
  ui.connectBtn.classList.add('hidden'); ui.disconnectBtn.classList.remove('hidden');
  ui.friendCode.value = code; ui.friendCode.disabled = true;
  rememberRecent(code, name);
  toast('Conectado! Agora cada um pode compartilhar a tela.');
  if (localStream) startOutgoing();
}

// ---------- Connection request (friend side) ----------
let requestTimer = null;
function showRequest(name) {
  const code = codeOf(conn);
  ui.requestTitle.textContent = (name || 'Alguém') + ' (' + code + ')';
  const c = conn;
  window.tela.promptOpen('connect', ui.requestTitle.textContent).then((where) => {
    if (where === 'window' && conn === c && !accepted) ui.request.classList.remove('hidden');
  });
  clearTimeout(requestTimer);
  requestTimer = setTimeout(() => answerRequest(false), 60000); // nobody answered
}
function hideRequest() { clearTimeout(requestTimer); ui.request.classList.add('hidden'); window.tela.promptClose('connect'); }
// called by background.js when the small request window is answered
window.onPromptAnswer = (kind, ok) => { if (kind === 'connect') answerRequest(ok); else remoteControl.answer(ok); };
function answerRequest(ok) {
  hideRequest();
  if (!conn || !conn.open) return;
  if (ok) { conn.send({ t: 'accept', name: myName }); markLinked(conn._friendName); return; }
  const c = conn;
  c.send({ t: 'reject' });
  conn = null;
  setTimeout(() => c.close(), 500);
  resetConnectUi();
  setStatus('Pronto: aguardando amigo', 'off');
}
ui.acceptBtn.onclick = () => answerRequest(true);
ui.rejectBtn.onclick = () => answerRequest(false);

// ---------- Recent connections ----------
const loadRecent = () => { try { return JSON.parse(localStorage.getItem('recent') || '[]'); } catch (_) { return []; } };
function rememberRecent(code, name) {
  const list = loadRecent().filter((r) => r.code !== code);
  const old = loadRecent().find((r) => r.code === code);
  list.unshift({ code, name: name || (old && old.name) || '', alias: (old && old.alias) || '', last: Date.now() });
  localStorage.setItem('recent', JSON.stringify(list.slice(0, 15)));
  renderRecent();
}
function renameRecent(code, alias) {
  localStorage.setItem('recent', JSON.stringify(loadRecent().map((r) => (r.code === code ? { ...r, alias } : r))));
  renderRecent();
}
function forgetRecent(code) {
  localStorage.setItem('recent', JSON.stringify(loadRecent().filter((r) => r.code !== code)));
  renderRecent();
}
function timeAgo(t) {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return 'agora';
  if (m < 60) return 'há ' + m + ' min';
  const h = Math.round(m / 60);
  if (h < 24) return 'há ' + h + ' h';
  const d = Math.round(h / 24);
  return d === 1 ? 'ontem' : 'há ' + d + ' dias';
}
function renderRecent() {
  const list = loadRecent();
  ui.recentList.innerHTML = '';
  if (!list.length) {
    ui.recentList.innerHTML = '<div class="recent-empty">Ninguém ainda. Depois da primeira conexão, o amigo aparece aqui e é só clicar.</div>';
    return;
  }
  for (const r of list) {
    const row = document.createElement('div'); row.className = 'recent-item';
    const info = document.createElement('div'); info.className = 'recent-info';
    const nm = document.createElement('div'); nm.className = 'recent-name'; nm.textContent = r.alias || r.name || 'Amigo'; nm.title = 'Clique duas vezes para dar um apelido';
    nm.ondblclick = () => editAlias(nm, r);
    const sub = document.createElement('div'); sub.className = 'recent-sub'; sub.textContent = r.code + ' · ' + timeAgo(r.last);
    info.append(nm, sub);
    const go = document.createElement('button'); go.className = 'primary small'; go.textContent = 'Conectar';
    go.onclick = () => { ui.recentPanel.classList.add('hidden'); if (conn) return toast('Desconecte antes de chamar outra pessoa.'); ui.friendCode.value = r.code; ui.connectBtn.click(); };
    const del = document.createElement('button'); del.className = 'ghost small'; del.textContent = '✕'; del.title = 'Tirar da lista';
    del.onclick = (e) => { e.stopPropagation(); forgetRecent(r.code); };
    const ren = document.createElement('button'); ren.className = 'ghost small'; ren.textContent = '✎'; ren.title = 'Dar um apelido';
    ren.onclick = () => editAlias(nm, r);
    row.append(info, go, ren, del);
    ui.recentList.append(row);
  }
}
function editAlias(nm, r) {
  const inp = document.createElement('input');
  inp.value = r.alias || r.name || ''; inp.maxLength = 40; inp.className = 'recent-edit';
  nm.replaceWith(inp); inp.focus(); inp.select();
  let done = false;
  const save = (keep) => { if (done) return; done = true; if (keep) renameRecent(r.code, inp.value.trim()); else renderRecent(); };
  inp.onkeydown = (e) => { if (e.key === 'Enter') save(true); if (e.key === 'Escape') save(false); };
  inp.onblur = () => save(true);
}
ui.recentBtn.onclick = (e) => { e.stopPropagation(); renderRecent(); ui.recentPanel.classList.toggle('hidden'); };
ui.recentPanel.onclick = (e) => e.stopPropagation();
document.addEventListener('click', () => ui.recentPanel.classList.add('hidden'));

function onFriendGone() {
  remoteControl.endAll();
  access.left();
  conn = null; accepted = false;
  hideRequest();
  closeOut(); closeIn();
  resetConnectUi();
  setStatus('Amigo desconectou', 'off');
}
function resetConnectUi() {
  access.closeAsk();
  ui.connectBtn.classList.remove('hidden'); ui.connectBtn.disabled = false;
  ui.disconnectBtn.classList.add('hidden'); ui.friendCode.disabled = false;
}
const send = (msg) => { if (linked()) conn.send(msg); };

async function onSignal(m) {
  lastHeard = Date.now();
  try {
    if (m.t === 'ping') { if (ui.status.className.includes('wait') && linked()) syncStatus(); return; }
    if (m.t === 'busy') { toast('Seu amigo já está conectado com outra pessoa.'); conn.close(); return; }
    if (m.t === 'hello' && !accepted) { conn._friendName = String(m.name || '').slice(0, 40); if (!(m.auth && await access.offer(conn))) showRequest(conn._friendName); return; }
    if (m.t.startsWith('auth')) return await access.onSignal(m);
    if (m.t === 'accept' && !accepted) { markLinked(String(m.name || '').slice(0, 40)); return; }
    if (m.t === 'reject') { toast('Seu amigo recusou a conexão.'); const c = conn; conn = null; c.close(); resetConnectUi(); setStatus('Pedido recusado', 'err'); return; }
    if (!accepted) return; // nothing else is allowed before the friend says yes
    if (m.t === 'offer') return await handleOffer(m.sdp);
    if (m.t === 'answer' && pcOut) {
      await pcOut.setRemoteDescription({ type: 'answer', sdp: tuneSdp(m.sdp) });
      for (const c of outQueue) await pcOut.addIceCandidate(c); outQueue = [];
      await applySenderParams();
      return;
    }
    if (m.t === 'ice') {
      // m.to says which of MY connections it belongs to
      const pc = m.to === 'out' ? pcOut : pcIn;
      const q = m.to === 'out' ? outQueue : inQueue;
      if (pc && pc.remoteDescription) await pc.addIceCandidate(m.c); else q.push(m.c);
      return;
    }
    if (m.t === 'stop') { closeIn(); remoteControl.onFriendStopped(); return; }
    if (m.t.startsWith('ctl-')) return await remoteControl.onSignal(m);
  } catch (e) { console.error('signal error', m.t, e); }
}

// ---------- SDP tuning: stable high bitrate + stereo audio ----------
function tuneSdp(sdp) {
  const kbps = parseInt(settings.bitrate, 10);
  const lines = sdp.split('\r\n');
  const videoPts = new Set(), opusPts = new Set();
  for (const l of lines) {
    const m = l.match(/^a=rtpmap:(\d+) (H264|VP8|VP9|AV1|H265)\//i); if (m) videoPts.add(m[1]);
    const o = l.match(/^a=rtpmap:(\d+) opus\//i); if (o) opusPts.add(o[1]);
  }
  const vParams = `x-google-start-bitrate=${Math.round(kbps * 0.8)};x-google-min-bitrate=${Math.round(kbps * 0.35)};x-google-max-bitrate=${kbps}`;
  const aParams = 'stereo=1;sprop-stereo=1;maxaveragebitrate=256000';
  const hasFmtp = new Set();
  const out = lines.map((l) => {
    const f = l.match(/^a=fmtp:(\d+) (.*)$/);
    if (!f) return l;
    hasFmtp.add(f[1]);
    if (videoPts.has(f[1]) && !f[2].includes('x-google')) return `${l};${vParams}`;
    if (opusPts.has(f[1]) && !f[2].includes('stereo=1')) return `${l};${aParams}`;
    return l;
  });
  // payloads without an fmtp line (e.g. VP8) get one right after their rtpmap
  const final = [];
  for (const l of out) {
    final.push(l);
    const m = l.match(/^a=rtpmap:(\d+) /);
    if (m && !hasFmtp.has(m[1])) {
      if (videoPts.has(m[1])) final.push(`a=fmtp:${m[1]} ${vParams}`);
      else if (opusPts.has(m[1])) final.push(`a=fmtp:${m[1]} ${aParams}`);
    }
  }
  return final.join('\r\n');
}

function preferCodec(transceiver, name) {
  if (!transceiver.setCodecPreferences || !RTCRtpSender.getCapabilities) return;
  const codecs = RTCRtpSender.getCapabilities('video').codecs;
  const want = codecs.filter((c) => c.mimeType.toLowerCase() === 'video/' + name.toLowerCase());
  if (name === 'H264') {
    // High profile first, packetization-mode=1
    const score = (c) => (/profile-level-id=64/.test(c.sdpFmtpLine) ? 2 : /profile-level-id=4d/.test(c.sdpFmtpLine) ? 1 : 0)
      + (/packetization-mode=1/.test(c.sdpFmtpLine) ? 3 : 0);
    want.sort((a, b) => score(b) - score(a));
  }
  const rest = codecs.filter((c) => !want.includes(c));
  if (want.length) transceiver.setCodecPreferences([...want, ...rest]);
  else toast(`Codec ${name} indisponível, usando o padrão.`);
}

// ---------- Outgoing (my screen) ----------
async function startOutgoing() {
  closeOut();
  if (!localStream || !linked()) return;
  pcOut = new RTCPeerConnection(ICE);
  pcOut.onicecandidate = (e) => e.candidate && send({ t: 'ice', to: 'in', c: e.candidate.toJSON() });
  pcOut.onconnectionstatechange = () => {
    if (pcOut && pcOut.connectionState === 'connected') applySenderParams();
    if (pcOut && pcOut.connectionState === 'failed') { toast('Conexão de vídeo falhou, tentando de novo…'); startOutgoing(); }
  };
  const vTrack = localStream.getVideoTracks()[0];
  const vt = pcOut.addTransceiver(vTrack, {
    direction: 'sendonly', streams: [localStream],
    sendEncodings: [{ maxBitrate: parseInt(settings.bitrate, 10) * 1000, maxFramerate: 60, scaleResolutionDownBy: 1, priority: 'high', networkPriority: 'high' }],
  });
  preferCodec(vt, settings.codec);
  const aTrack = localStream.getAudioTracks()[0];
  if (aTrack) pcOut.addTransceiver(aTrack, { direction: 'sendonly', streams: [localStream] });

  const offer = await pcOut.createOffer();
  await pcOut.setLocalDescription(offer);
  send({ t: 'offer', sdp: pcOut.localDescription.sdp });
}

async function applySenderParams() {
  if (!pcOut) return;
  const prefs = { both: 'maintain-framerate-and-resolution', motion: 'maintain-framerate', detail: 'maintain-resolution' };
  for (const sender of pcOut.getSenders()) {
    if (!sender.track || sender.track.kind !== 'video') continue;
    const p = sender.getParameters();
    if (!p.encodings || !p.encodings.length) p.encodings = [{}];
    p.encodings[0].maxBitrate = parseInt(settings.bitrate, 10) * 1000;
    p.encodings[0].maxFramerate = 60;
    p.encodings[0].scaleResolutionDownBy = 1;
    p.encodings[0].priority = 'high';
    p.encodings[0].networkPriority = 'high';
    p.degradationPreference = prefs[settings.mode];
    try { await sender.setParameters(p); }
    catch (e) {
      // older engines don't know maintain-framerate-and-resolution
      p.degradationPreference = 'maintain-resolution';
      try { await sender.setParameters(p); } catch (e2) { console.warn('setParameters', e2); }
    }
  }
}

function closeOut() {
  if (pcOut) { pcOut.close(); pcOut = null; }
  outQueue = [];
}

// ---------- Incoming (friend's screen) ----------
const placeholderDefault = { title: $('placeholderTitle').innerHTML, text: $('placeholderText').innerHTML };
function setPlaceholder(title, text) {
  $('placeholderTitle').innerHTML = title;
  $('placeholderText').innerHTML = text;
  ui.remotePlaceholder.classList.remove('hidden');
}
const CONNECT_FAIL_TEXT = 'A internet de um de vocês não deixou os dois computadores se ligarem direto, '
  + 'e o servidor de retransmissão não respondeu.<br />Tentem de novo: parem e voltem a compartilhar a tela.';
let noVideoTimer = null;

async function handleOffer(sdp) {
  closeIn();
  setPlaceholder('Conectando o vídeo…', 'Seu amigo começou a compartilhar a tela. Isso leva alguns segundos.');
  pcIn = new RTCPeerConnection(ICE);
  pcIn.onicecandidate = (e) => e.candidate && send({ t: 'ice', to: 'out', c: e.candidate.toJSON() });
  const thisPc = pcIn;
  pcIn.oniceconnectionstatechange = () => {
    if (thisPc === pcIn && thisPc.iceConnectionState === 'failed') setPlaceholder('Não foi possível ligar os dois computadores', CONNECT_FAIL_TEXT);
  };
  // no picture after 20 s: say so instead of leaving a black screen
  noVideoTimer = setTimeout(() => {
    if (thisPc === pcIn && !ui.remoteVideo.videoWidth) setPlaceholder('O vídeo não chegou', CONNECT_FAIL_TEXT);
  }, 20000);
  const remoteStream = new MediaStream();
  pcIn.ontrack = (e) => {
    remoteStream.addTrack(e.track);
    try { e.receiver.jitterBufferTarget = 40; } catch (_) {}
    ui.remoteVideo.srcObject = remoteStream;
    ui.remoteVideo.volume = parseFloat(ui.volume.value);
    ui.remoteStats.classList.remove('hidden');
    ui.remoteVideo.play().catch(() => {});
  };
  await pcIn.setRemoteDescription({ type: 'offer', sdp });
  for (const c of inQueue) await pcIn.addIceCandidate(c); inQueue = [];
  const answer = await pcIn.createAnswer();
  await pcIn.setLocalDescription(answer);
  // the sender munges this answer itself (tuneSdp), so it can use its own bitrate settings
  send({ t: 'answer', sdp: pcIn.localDescription.sdp });
}

// the placeholder only goes away once real frames arrive
ui.remoteVideo.addEventListener('loadeddata', () => ui.remotePlaceholder.classList.add('hidden'));

function closeIn() {
  if (pcIn) { pcIn.close(); pcIn = null; }
  clearTimeout(noVideoTimer);
  inQueue = [];
  ui.remoteVideo.srcObject = null;
  setPlaceholder(placeholderDefault.title, placeholderDefault.text);
  ui.remoteStats.classList.add('hidden');
}

// ---------- Screen capture ----------
let pickerRun = 0;
async function openPicker() {
  const run = ++pickerRun;
  ui.screens.innerHTML = '<p class="loading">Carregando…</p>'; ui.windows.innerHTML = '';
  ui.picker.classList.remove('hidden');
  const sources = await window.tela.listSources();
  if (run !== pickerRun) return;
  ui.screens.innerHTML = '';
  const windowImgs = {};
  for (const s of sources) {
    const el = document.createElement('div');
    el.className = 'source';
    const img = document.createElement('img');
    if (s.thumb) img.src = s.thumb;
    else { img.className = 'pending'; if (s.icon) img.src = s.icon; windowImgs[s.id] = img; }
    const label = document.createElement('div'); label.textContent = s.name;
    el.append(img, label);
    el.onclick = () => { pickerRun++; ui.picker.classList.add('hidden'); startCapture(s.id); };
    (s.isScreen ? ui.screens : ui.windows).appendChild(el);
  }
  // window previews are slow to make, so they fill in after the list is already usable
  const thumbs = await window.tela.windowThumbs().catch(() => ({}));
  if (run !== pickerRun) return;
  for (const [id, data] of Object.entries(thumbs)) {
    if (windowImgs[id]) { windowImgs[id].src = data; windowImgs[id].className = ''; }
  }
}

async function startCapture(sourceId, silent = false) {
  saveSettings();
  if (sourceId !== currentSourceId) remoteControl.stopHosting(); // allowed for the other screen only
  stopCapture(false);
  const h = parseInt(settings.resolution, 10);
  const w = Math.round(h * 16 / 9);
  try {
    currentSourceId = sourceId;
    await window.tela.selectSource(sourceId, settings.audio);
    localStream = await navigator.mediaDevices.getDisplayMedia({
      video: { width: { max: w }, height: { max: h }, frameRate: { ideal: 60, max: 60 } },
      audio: settings.audio,
    });
  } catch (e) {
    console.error(e); toast('Não foi possível capturar a tela: ' + e.message); return false;
  }
  const vTrack = localStream.getVideoTracks()[0];
  // "motion" tells the encoder this is real video, not a static screencast (keeps 60 fps)
  vTrack.contentHint = settings.mode === 'detail' ? 'detail' : 'motion';
  try { await vTrack.applyConstraints({ width: { max: w }, height: { max: h }, frameRate: { ideal: 60, max: 60 } }); } catch (_) {}
  vTrack.onended = () => stopCapture(true);

  ui.localVideo.srcObject = localStream;
  ui.localWrap.classList.remove('hidden');
  ui.shareBtn.textContent = 'Trocar tela';
  ui.stopBtn.classList.remove('hidden'); ui.pipBtn.classList.remove('hidden');
  if (settings.audio && !localStream.getAudioTracks().length) toast('Áudio do PC indisponível: enviando só o vídeo.');
  if (silent) { if (linked()) startOutgoing(); return true; }
  if (linked()) startOutgoing();
  else toast('Tela pronta. Ela vai ser enviada assim que vocês conectarem.');
}

function stopCapture(notify) {
  if (notify) remoteControl.stopHosting();
  if (localStream) localStream.getTracks().forEach((t) => t.stop());
  localStream = null;
  if (notify) currentSourceId = null;
  closeOut();
  if (notify) send({ t: 'stop' });
  ui.localVideo.srcObject = null;
  ui.localWrap.classList.add('hidden'); ui.localWrap.classList.remove('big');
  ui.shareBtn.textContent = 'Compartilhar minha tela';
  ui.stopBtn.classList.add('hidden'); ui.pipBtn.classList.add('hidden');
}

// ---------- Live stats ----------
const prev = { out: null, in: null };
async function updateStats() {
  if (pcOut) ui.localStats.textContent = await statText(pcOut, 'out');
  else ui.localStats.textContent = localStream ? 'Aguardando amigo…' : '';
  if (pcIn) ui.remoteStats.textContent = await statText(pcIn, 'in');
}
async function statText(pc, dir) {
  const report = await pc.getStats();
  let rtp, pair, remoteCand, codecs = {};
  report.forEach((s) => {
    if (s.type === (dir === 'out' ? 'outbound-rtp' : 'inbound-rtp') && s.kind === 'video') rtp = s;
    if (s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded') pair = s;
    if (s.type === 'codec') codecs[s.id] = s;
  });
  if (pair) remoteCand = report.get(pair.remoteCandidateId);
  if (!rtp) return dir === 'out' ? 'Conectando…' : '';
  const bytes = dir === 'out' ? rtp.bytesSent : rtp.bytesReceived;
  const p = prev[dir]; prev[dir] = { bytes, ts: rtp.timestamp };
  const mbps = p ? ((bytes - p.bytes) * 8 / ((rtp.timestamp - p.ts) / 1000) / 1e6).toFixed(1) : '…';
  const codec = codecs[rtp.codecId] ? codecs[rtp.codecId].mimeType.split('/')[1] : '?';
  const rtt = pair && pair.currentRoundTripTime != null ? Math.round(pair.currentRoundTripTime * 1000) + ' ms' : '?';
  const route = remoteCand ? (remoteCand.candidateType === 'relay' ? 'via servidor' : 'direto') : '?';
  const lines = [
    `${rtp.frameWidth || '?'}x${rtp.frameHeight || '?'} @ ${Math.round(rtp.framesPerSecond || 0)} fps`,
    `${mbps} Mbps  ${codec}  ${rtt}  ${route}`,
  ];
  if (dir === 'out') {
    if (rtp.encoderImplementation) lines.push('encoder: ' + rtp.encoderImplementation + (rtp.powerEfficientEncoder ? ' (GPU)' : ''));
    if (rtp.qualityLimitationReason && rtp.qualityLimitationReason !== 'none') {
      lines.push('limitado por: ' + ({ bandwidth: 'internet (upload)', cpu: 'processador' }[rtp.qualityLimitationReason] || rtp.qualityLimitationReason));
    }
  } else if (rtp.packetsLost) {
    lines.push(`perda: ${rtp.packetsLost} pacotes`);
  }
  return lines.join('\n');
}
setInterval(() => updateStats().catch(() => {}), 1000);

// ---------- UI wiring ----------
ui.copyCode.onclick = () => { navigator.clipboard.writeText(myCode); toast('Código copiado!'); };
ui.connectBtn.onclick = () => {
  const code = ui.friendCode.value.trim().toUpperCase();
  if (code.length !== 6) return toast('O código tem 6 caracteres.');
  if (code === myCode) return toast('Esse é o seu próprio código 🙂');
  if (!peer || !peer.open) return toast('Ainda conectando ao servidor, tente em alguns segundos.');
  ui.connectBtn.disabled = true;
  const c = peer.connect(toPeerId(code), { reliable: true, serialization: 'json' });
  attachConn(c, true);
  // 15 s to reach the friend's app, then 60 s for them to click Permitir
  setTimeout(() => { if (conn === c && !c.open) { c.close(); conn = null; resetConnectUi(); setStatus('Amigo não respondeu', 'err'); } }, 15000);
  setTimeout(() => { if (conn === c && !accepted) { c.close(); conn = null; resetConnectUi(); setStatus('Seu amigo não respondeu o pedido', 'err'); } }, 75000);
};
ui.friendCode.addEventListener('keydown', (e) => { if (e.key === 'Enter') ui.connectBtn.click(); });
ui.disconnectBtn.onclick = () => { const c = conn; if (c && c._trusted) window.tela.access('pause'); onFriendGone(); if (c) c.close(); setStatus('Pronto: aguardando amigo', 'off'); };
ui.shareBtn.onclick = openPicker;
ui.stopBtn.onclick = () => stopCapture(true);
ui.pickerClose.onclick = () => { pickerRun++; ui.picker.classList.add('hidden'); };

ui.mode.onchange = ui.bitrate.onchange = () => {
  saveSettings();
  if (localStream) localStream.getVideoTracks()[0].contentHint = settings.mode === 'detail' ? 'detail' : 'motion';
  if (pcOut) { applySenderParams(); startOutgoing(); } // renegotiate so the SDP bitrate hints update too
};
// resolution and PC audio need a new capture of the same screen; codec only needs renegotiation
ui.resolution.onchange = ui.audio.onchange = async () => {
  saveSettings();
  if (localStream && currentSourceId) { if (await startCapture(currentSourceId, true)) toast('Mudança aplicada.', 1800); }
};
ui.codec.onchange = () => {
  saveSettings();
  if (pcOut) { startOutgoing(); toast('Mudança aplicada.', 1800); }
};

ui.volume.oninput = () => { ui.remoteVideo.volume = parseFloat(ui.volume.value); ui.remoteVideo.muted = false; ui.muteBtn.textContent = '🔊'; };
ui.muteBtn.onclick = () => { ui.remoteVideo.muted = !ui.remoteVideo.muted; ui.muteBtn.textContent = ui.remoteVideo.muted ? '🔇' : '🔊'; };

async function toggleFs() {
  const fs = await window.tela.toggleFullscreen();
  document.body.classList.toggle('fullscreen', fs);
}
window.tela.onLeftFullscreen(() => document.body.classList.remove('fullscreen'));
ui.fsBtn.onclick = toggleFs;
ui.remoteVideo.ondblclick = () => { if (!remoteControl.driving) toggleFs(); };
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && document.body.classList.contains('fullscreen')) toggleFs(); });
ui.localWrap.onclick = () => ui.localWrap.classList.toggle('big');
// hides only my own preview; the capture and what the friend receives are untouched
function setPipHidden(hide) {
  localStorage.setItem('pipHidden', hide ? '1' : '');
  document.body.classList.toggle('pip-hidden', hide);
  if (hide) ui.localWrap.classList.remove('big');
  ui.pipBtn.textContent = hide ? 'Mostrar minha tela' : 'Ocultar minha tela';
}
ui.pipBtn.onclick = () => setPipHidden(!document.body.classList.contains('pip-hidden'));
ui.pipHide.onclick = (e) => { e.stopPropagation(); setPipHidden(true); };
setPipHidden(localStorage.getItem('pipHidden') === '1');

// ---------- Tray menu (background.js) ----------
let lastTray = '', trayBusy = false;
function tellTray() {
  const s = { sharing: !!localStream, source: currentSourceId, sendSound: ui.audio.checked, hearSound: !ui.remoteVideo.muted, linked: linked() };
  if (JSON.stringify(s) !== lastTray) { lastTray = JSON.stringify(s); window.tela.trayState(s); }
}
// Returns a message when there is something to tell, since the window is usually hidden.
window.trayAction = async (what, value) => {
  if (trayBusy) return '';
  trayBusy = true;
  try {
    if (what === 'share' && !(localStream && currentSourceId === value)) {
      if (!(await startCapture(value, true))) return 'Não foi possível compartilhar essa tela.';
      if (!linked()) return 'Tela pronta. Ela vai ser enviada assim que vocês conectarem.';
    }
    if (what === 'picker') openPicker();
    if (what === 'stop' && localStream) stopCapture(true);
    if (what === 'sendSound' && ui.audio.checked !== value) { ui.audio.checked = value; await ui.audio.onchange(); }
    if (what === 'hearSound' && ui.remoteVideo.muted === value) ui.muteBtn.click();
    return '';
  } finally { trayBusy = false; tellTray(); }
};

// ---------- Auto-update ----------
const upd = { bar: $('updateBar'), text: $('updateText'), fill: $('updateFill'), btn: $('updateBtn') };
let lastBusy = null;
setInterval(() => {
  // while connected or sharing, a downloaded update waits instead of restarting the app
  const busy = linked() || !!localStream;
  if (busy !== lastBusy) { lastBusy = busy; window.tela.setBusy(busy); }
  tellTray();
}, 500);

window.tela.onUpdate((s) => {
  if (s.state === 'error') { upd.bar.classList.add('hidden'); return; } // no internet or GitHub down: just keep using this version
  upd.bar.classList.remove('hidden');
  upd.btn.classList.toggle('hidden', s.state !== 'ready');
  upd.fill.parentElement.classList.toggle('hidden', s.state !== 'downloading');
  if (s.state === 'downloading') {
    upd.text.textContent = `Baixando atualização v${s.version}… ${s.pct}%`;
    upd.fill.style.width = s.pct + '%';
  } else if (s.state === 'restarting') {
    upd.text.textContent = `Atualização v${s.version} pronta. Reiniciando…`;
  } else if (s.state === 'ready') {
    upd.text.textContent = s.ask ? `Atualização v${s.version} pronta. O Windows vai pedir autorização.` : `Atualização v${s.version} pronta. Instala quando você fechar o app.`;
  }
});
upd.btn.onclick = () => window.tela.applyUpdate();

window.tela.version().then((v) => {
  document.title = 'IndoTela v' + v;
  const prevVersion = localStorage.getItem('version');
  if (prevVersion && prevVersion !== v) toast(`IndoTela atualizado para a versão ${v}!`, 5000);
  localStorage.setItem('version', v);
});

// relay server first (used only when the two PCs can't connect directly), then go online
window.tela.iceConfig().then((cfg) => {
  if (cfg.turn) ICE.iceServers.push(cfg.turn);
  if (cfg.forceRelay) ICE.iceTransportPolicy = 'relay';
}).catch(() => {}).finally(startPeer);
window.tela.userName().then((n) => { myName = String(n || '').slice(0, 40); }).catch(() => {});
