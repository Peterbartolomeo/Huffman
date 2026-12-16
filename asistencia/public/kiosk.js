const [, , slug, sucursal] = location.pathname.split('/');
const base = `/api/kiosko/${slug}/${sucursal}`;
const $ = (id) => document.getElementById(id);
let cfg = { zona_horaria: 'America/Mexico_City', pide_ubicacion: false };

fetch(base).then((r) => r.json()).then((c) => {
  if (c.error) { $('empresa').textContent = c.error; $('f').hidden = true; return; }
  cfg = c; $('empresa').textContent = `${c.nombre} · ${c.sucursal}`;
});
const tick = () => { $('reloj').textContent = new Date().toLocaleTimeString('es-MX', { timeZone: cfg.zona_horaria, hour12: false }); };
setInterval(tick, 1000); tick();

const ubicacion = () => new Promise((ok) => {
  if (!cfg.pide_ubicacion || !navigator.geolocation) return ok({});
  navigator.geolocation.getCurrentPosition((p) => ok({ lat: p.coords.latitude, lon: p.coords.longitude }), () => ok({}), { timeout: 4000 });
});

$('f').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  $('btn').disabled = true;
  const res = $('res'); res.hidden = false; res.className = 'res'; res.textContent = 'Registrando…';
  try {
    const r = await fetch(`${base}/marcar`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ codigo: $('codigo').value.trim(), pin: $('pin').value, ...(await ubicacion()) }),
    });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || 'Error');
    const hora = new Date(d.ts).toLocaleTimeString('es-MX', { timeZone: d.zona_horaria, hour12: false });
    res.className = 'res ok'; res.textContent = `${d.nombre}: ${d.tipo.toUpperCase()} registrada a las ${hora}`;
    $('f').reset(); $('codigo').focus();
    setTimeout(() => { res.hidden = true; }, 6000);
  } catch (e) { res.className = 'res err'; res.textContent = e.message; $('pin').value = ''; }
  finally { $('btn').disabled = false; }
});
