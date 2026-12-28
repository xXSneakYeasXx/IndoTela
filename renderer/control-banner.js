const q = new URLSearchParams(location.search);
document.getElementById('text').textContent = q.get('name') + ' está controlando seu PC';
if (q.get('small')) {
  document.body.className = 'small';
  document.getElementById('text').textContent = q.get('name') + ' no controle';
  document.getElementById('stop').title = 'Ctrl+Alt+F12';
} else if (q.get('key')) document.getElementById('stop').textContent = 'Parar (Ctrl+Alt+F12)';
document.getElementById('stop').onclick = () => window.tela.controlStop();

// the dash hides the notice behind a thin red tab; clicking the tab brings it back
document.getElementById('hide').onclick = (e) => {
  e.stopPropagation();
  document.body.classList.add('tab');
  document.body.title = document.getElementById('text').textContent + ' – clique para abrir';
  window.tela.controlShrink(true);
};
document.body.onclick = () => {
  if (!document.body.classList.contains('tab')) return;
  document.body.classList.remove('tab');
  document.body.title = '';
  window.tela.controlShrink(false);
};
