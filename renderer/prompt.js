const q = new URLSearchParams(location.search);
const el = (id) => document.getElementById(id);
el('name').textContent = q.get('name');
if (q.get('kind') === 'control') {
  el('text').textContent = 'quer ver a sua tela inteira e usar o seu mouse e teclado. Permita só se você confia.';
  el('yes').className = 'control';
  el('yes').textContent = 'Permitir controle';
} else el('text').textContent = 'quer se conectar com você para compartilhar telas.';
el('yes').onclick = () => window.tela.promptAnswer(true);
el('no').onclick = () => window.tela.promptAnswer(false);
