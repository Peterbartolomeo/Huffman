const f = document.getElementById('f'), msg = document.getElementById('msg');
// Si el vendedor exige código de invitación, el enlace /registro?codigo=XXXX lo rellena.
const c = new URLSearchParams(location.search).get('codigo');
if (c) { f.codigo.value = c; }
document.getElementById('rcodigo').hidden = !c;
f.addEventListener('submit', async (e) => {
  e.preventDefault(); msg.textContent = '';
  const r = await fetch('/api/registro', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nombre: f.nombre.value, email: f.email.value, password: f.password.value, codigo: f.codigo.value }) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) { msg.textContent = d.error || 'No se pudo crear la cuenta'; if (r.status === 403) document.getElementById('rcodigo').hidden = false; return; }
  location.href = '/';
});
