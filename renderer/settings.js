'use strict';
// Settings dialog. The values live in the main process (background.js).
const cfgUi = { box: $('settings'), start: $('cfgStart'), background: $('cfgBackground'), silent: $('cfgSilent') };
function showCfg(c) {
  cfgUi.start.checked = c.startWithWindows; cfgUi.start.disabled = !c.canStartWithWindows;
  cfgUi.background.checked = c.background; cfgUi.silent.checked = c.silentAllow;
}
async function openSettings() {
  const [c, a, adm] = await Promise.all([window.tela.configGet(), window.tela.access('get'), window.tela.adminGet()]);
  showCfg(c); showAccess(a); showAdmin(adm);
  cfgUi.box.classList.remove('hidden');
}
$('settingsBtn').onclick = openSettings;
$('settingsClose').onclick = () => cfgUi.box.classList.add('hidden');
window.tela.onOpenSettings(openSettings);
for (const [box, key] of [[cfgUi.start, 'startWithWindows'], [cfgUi.background, 'background'], [cfgUi.silent, 'silentAllow']]) {
  box.onchange = async () => showCfg(await window.tela.configSet(key, box.checked));
}

// ---------- Access with a password (access.js) ----------
const accUi = { on: $('cfgAccess'), panel: $('accessPanel'), state: $('accessState'), pass: $('accessPass'), savePass: $('accessPassSave'), friends: $('accessFriends'), log: $('accessLog') };
function showAccess(a) {
  accUi.on.checked = a.enabled; accUi.panel.classList.toggle('hidden', !a.enabled);
  accUi.state.textContent = !a.hasPassword ? `Falta criar a senha (pelo menos ${a.minPassword} caracteres). Até lá, ninguém entra sem permissão.`
    : !a.trusted.length ? 'Senha criada. Falta marcar quem pode entrar.'
      : a.locked ? 'Senha errada muitas vezes: a entrada com senha está bloqueada por 15 minutos.'
        : 'Funciona com o PC ligado, sem estar bloqueado nem suspenso, e com o IndoTela aberto.';
  accUi.pass.placeholder = a.hasPassword ? 'Trocar a senha de acesso' : 'Nova senha de acesso';
  const list = new Map(a.trusted.map((t) => [t.code, { ...t, on: true }]));
  for (const r of loadRecent()) list.set(r.code, { code: r.code, name: r.alias || r.name || 'Amigo', on: list.has(r.code) });
  accUi.friends.innerHTML = '';
  if (!list.size) accUi.friends.innerHTML = '<small>Ninguém na lista ainda. Conecte uma vez com o amigo do jeito normal e ele aparece aqui.</small>';
  for (const f of list.values()) {
    const row = document.createElement('label'), box = document.createElement('input'), name = document.createElement('span'), code = document.createElement('small');
    box.type = 'checkbox'; box.checked = f.on; name.textContent = f.name || 'Amigo'; code.textContent = f.code;
    box.onchange = async () => {
      if (!box.checked && conn && conn._trusted && codeOf(conn) === f.code) { remoteControl.stopHosting(); conn._trusted = false; }
      showAccess(await window.tela.access('trust', f.code, f.name, box.checked));
    };
    row.append(box, name, code); accUi.friends.append(row);
  }
  accUi.log.textContent = a.log.length ? 'Últimas entradas:\n' + a.log.map((l) => `${l.name || l.code}, ${new Date(l.at).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}`).join('\n') : '';
}
accUi.on.onchange = async () => {
  if (!accUi.on.checked && conn && conn._trusted) { remoteControl.stopHosting(); conn._trusted = false; }
  showAccess(await window.tela.access('enable', accUi.on.checked));
};
accUi.savePass.onclick = async () => {
  accUi.savePass.disabled = true;
  const a = await window.tela.access('password', accUi.pass.value);
  accUi.savePass.disabled = false;
  if (!a) return toast('A senha precisa ter pelo menos 8 caracteres.');
  accUi.pass.value = ''; showAccess(a); toast('Senha de acesso salva.');
};
accUi.pass.onkeydown = (e) => { if (e.key === 'Enter') accUi.savePass.click(); };

// ---------- Administrator windows (admin.js) ----------
const admUi = { on: $('cfgAdmin'), text: $('adminText'), get: $('adminDownload') };
function showAdmin(a) {
  admUi.on.checked = a.always || a.on; admUi.on.disabled = a.always || !a.installed;
  admUi.get.classList.toggle('hidden', a.always || a.installed);
  admUi.text.textContent = a.always ? 'Já funciona: este Windows está com o Controle de Conta de Usuário desligado e abre tudo como administrador.'
    : !a.installed ? 'Precisa da versão instalada do IndoTela. Esta é a portátil.'
      : a.on && !a.elevated ? 'Ligado, mas o IndoTela abriu sem poder de administrador. Desligue e ligue de novo.'
        : 'O IndoTela passa a abrir como administrador, para o amigo conseguir clicar em programas de administrador. O Windows pede autorização uma vez.';
  if (a.error) toast(a.error, 6000);
}
admUi.on.onchange = async () => { admUi.on.disabled = true; showAdmin(await window.tela.adminSet(admUi.on.checked)); };
admUi.get.onclick = () => window.tela.openDownloads();
