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
  shareBtn: $('shareBtn'), stopBtn: $('stopBtn'),
  mode: $('mode'), bitrate: $('bitrate'), resolution: $('resolution'), codec: $('codec'), audio: $('audio'),
  remoteVideo: $('remoteVideo'), remotePlaceholder: $('remotePlaceholder'), remoteStats: $('remoteStats'),
  localWrap: $('localWrap'), localVideo: $('localVideo'), localStats: $('localStats'),
  muteBtn: $('muteBtn'), volume: $('volume'), fsBtn: $('fsBtn'),
  picker: $('picker'), screens: $('screens'), windows: $('windows'), pickerClose: $('pickerClose'),
  toast: $('toast'),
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
let localStream = null;   // my captured screen
let currentSourceId = null; // what I'm sharing, so settings can be reapplied without the picker
let pcOut = null;         // my screen -> friend
let pcIn = null;          // friend's screen -> me
let outQueue = [], inQueue = []; // ICE candidates that arrived early

// ---------- Signaling server (PeerJS) ----------
function startPeer() {
  ui.myCode.textContent = myCode;
  setStatus('Conectando ao servidor…', 'wait');
  peer = new Peer(toPeerId(myCode), { debug: 1, config: ICE });

  peer.on('open', () => {
    localStorage.setItem('myCode', myCode);
    if (!conn) setStatus('Pronto: aguardando amigo', 'off');
  });
  peer.on('connection', (c) => {
    if (conn && conn.open) { c.on('open', () => { c.send({ t: 'busy' }); setTimeout(() => c.close(), 500); }); return; }
    attachConn(c);
  });
  peer.on('disconnected', () => {
    if (!peer.destroyed) setTimeout(() => !peer.destroyed && peer.reconnect(), 2000);
  });
  peer.on('error', (err) => {
    console.warn('peer error', err.type, err);
    if (err.type === 'unavailable-id') {
      myCode = randomCode(); peer.destroy(); startPeer();
    } else if (err.type === 'peer-unavailable') {
      setStatus('Código não encontrado', 'err');
      toast('Não achei esse código. Confira se o app do seu amigo está aberto.');
      resetConnectUi();
    } else if (['network', 'server-error', 'socket-error', 'socket-closed'].includes(err.type)) {
      setStatus('Sem conexão com o servidor, tentando de novo…', 'err');
      setTimeout(() => { if (peer.disconnected && !peer.destroyed) peer.reconnect(); }, 3000);
    }
  });
}

function attachConn(c) {
  conn = c;
  setStatus('Conectando ao amigo…', 'wait');
  c.on('open', () => {
    setStatus('Conectado com ' + c.peer.slice(ID_PREFIX.length).toUpperCase(), 'on');
    ui.connectBtn.classList.add('hidden'); ui.disconnectBtn.classList.remove('hidden');
    ui.friendCode.value = c.peer.slice(ID_PREFIX.length).toUpperCase(); ui.friendCode.disabled = true;
    toast('Conectado! Agora cada um pode compartilhar a tela.');
    if (localStream) startOutgoing();
  });
  c.on('data', onSignal);
  c.on('close', () => { if (conn === c) onFriendGone(); });
  c.on('error', (e) => console.warn('conn error', e));
}

function onFriendGone() {
  conn = null;
  closeOut(); closeIn();
  resetConnectUi();
  setStatus('Amigo desconectou', 'off');
}
function resetConnectUi() {
  ui.connectBtn.classList.remove('hidden'); ui.connectBtn.disabled = false;
  ui.disconnectBtn.classList.add('hidden'); ui.friendCode.disabled = false;
}
const send = (msg) => { if (conn && conn.open) conn.send(msg); };

async function onSignal(m) {
  try {
    if (m.t === 'busy') { toast('Seu amigo já está conectado com outra pessoa.'); conn.close(); return; }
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
    if (m.t === 'stop') { closeIn(); return; }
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
  if (!localStream || !conn || !conn.open) return;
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
  ui.stopBtn.classList.remove('hidden');
  if (settings.audio && !localStream.getAudioTracks().length) toast('Áudio do PC indisponível: enviando só o vídeo.');
  if (silent) { if (conn && conn.open) startOutgoing(); return true; }
  if (conn && conn.open) startOutgoing();
  else toast('Tela pronta. Ela vai ser enviada assim que vocês conectarem.');
}

function stopCapture(notify) {
  if (localStream) localStream.getTracks().forEach((t) => t.stop());
  localStream = null;
  if (notify) currentSourceId = null;
  closeOut();
  if (notify) send({ t: 'stop' });
  ui.localVideo.srcObject = null;
  ui.localWrap.classList.add('hidden'); ui.localWrap.classList.remove('big');
  ui.shareBtn.textContent = 'Compartilhar minha tela';
  ui.stopBtn.classList.add('hidden');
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
  attachConn(peer.connect(toPeerId(code), { reliable: true, serialization: 'json' }));
  setTimeout(() => { if (conn && !conn.open) { conn.close(); conn = null; resetConnectUi(); setStatus('Amigo não respondeu', 'err'); } }, 15000);
};
ui.friendCode.addEventListener('keydown', (e) => { if (e.key === 'Enter') ui.connectBtn.click(); });
ui.disconnectBtn.onclick = () => { if (conn) conn.close(); onFriendGone(); setStatus('Pronto: aguardando amigo', 'off'); };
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
ui.fsBtn.onclick = toggleFs;
ui.remoteVideo.ondblclick = toggleFs;
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && document.body.classList.contains('fullscreen')) toggleFs(); });
ui.localWrap.onclick = () => ui.localWrap.classList.toggle('big');

// ---------- Auto-update ----------
const upd = { bar: $('updateBar'), text: $('updateText'), fill: $('updateFill'), btn: $('updateBtn') };
let lastBusy = null;
setInterval(() => {
  // while connected or sharing, a downloaded update waits instead of restarting the app
  const busy = !!(conn && conn.open) || !!localStream;
  if (busy !== lastBusy) { lastBusy = busy; window.tela.setBusy(busy); }
}, 500);

window.tela.onUpdate((s) => {
  if (s.state === 'error') return; // no internet or GitHub down: just keep using this version
  upd.bar.classList.remove('hidden');
  upd.btn.classList.toggle('hidden', s.state !== 'ready');
  upd.fill.parentElement.classList.toggle('hidden', s.state !== 'downloading');
  if (s.state === 'downloading') {
    upd.text.textContent = `Baixando atualização v${s.version}… ${s.pct}%`;
    upd.fill.style.width = s.pct + '%';
  } else if (s.state === 'restarting') {
    upd.text.textContent = `Atualização v${s.version} pronta. Reiniciando…`;
  } else if (s.state === 'ready') {
    upd.text.textContent = `Atualização v${s.version} pronta. Instala quando você fechar o app.`;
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
