'use strict';
// Settings dialog. The values live in the main process (background.js).
const cfgUi = { box: $('settings'), start: $('cfgStart'), background: $('cfgBackground'), silent: $('cfgSilent') };
function showCfg(c) {
  cfgUi.start.checked = c.startWithWindows; cfgUi.start.disabled = !c.canStartWithWindows;
  cfgUi.background.checked = c.background; cfgUi.silent.checked = c.silentAllow;
}
async function openSettings() { showCfg(await window.tela.configGet()); cfgUi.box.classList.remove('hidden'); }
$('settingsBtn').onclick = openSettings;
$('settingsClose').onclick = () => cfgUi.box.classList.add('hidden');
window.tela.onOpenSettings(openSettings);
for (const [box, key] of [[cfgUi.start, 'startWithWindows'], [cfgUi.background, 'background'], [cfgUi.silent, 'silentAllow']]) {
  box.onchange = async () => showCfg(await window.tela.configSet(key, box.checked));
}
