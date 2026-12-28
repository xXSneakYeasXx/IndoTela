const q = new URLSearchParams(location.search);
document.getElementById('text').textContent = q.get('name') + ' está controlando seu PC';
if (q.get('key')) document.getElementById('stop').textContent = 'Parar (Ctrl+Alt+F12)';
document.getElementById('stop').onclick = () => window.tela.controlStop();
