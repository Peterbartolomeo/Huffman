const app = document.getElementById('app');
const h = (tag, props = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) k.startsWith('on') ? el.addEventListener(k.slice(2), v) : k === 'class' ? (el.className = v) : el.setAttribute(k, v);
  for (const k of kids.flat()) if (k != null) el.append(k.nodeType ? k : document.createTextNode(k));
  return el;
};
const api = async (path, method = 'GET', body) => {
  const r = await fetch('/api/admin/' + path, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== 'login') return login();
  if (!r.ok) throw new Error(d.error || 'Error');
  return d;
};
const hoy = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
const hace = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d.toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' }); };
const fmt = (iso) => new Date(iso).toLocaleString('es-MX', { timeZone: 'America/Mexico_City', hour12: false });
const tabla = (cols, filas, fila) => h('table', {}, h('thead', {}, h('tr', {}, cols.map((c) => h('th', {}, c)))), h('tbody', {}, filas.map(fila)));

function login(msg) {
  app.replaceChildren(h('div', { class: 'card', style: 'max-width:380px;margin:40px auto' },
    h('h1', {}, 'Administración de asistencia'),
    h('form', { onsubmit: async (e) => { e.preventDefault(); try { await api('login', 'POST', { email: e.target.email.value, password: e.target.password.value }); inicio(); } catch (x) { login(x.message); } } },
      h('div', { class: 'row' }, h('input', { name: 'email', type: 'email', placeholder: 'Correo', required: '' })),
      h('div', { class: 'row' }, h('input', { name: 'password', type: 'password', placeholder: 'Contraseña', required: '' })),
      h('button', {}, 'Entrar'), msg ? h('p', { class: 'err' }, msg) : null)));
}

async function inicio() {
  const yo = await api('yo'); if (!yo) return;
  const cont = h('div');
  const tabs = { Empleados: vEmpleados, Registros: vRegistros, Reporte: vReporte, Integridad: vIntegridad };
  const nav = h('div', { class: 'row tabs' });
  const ir = async (n) => { [...nav.children].forEach((b) => b.classList.toggle('on', b.textContent === n)); cont.replaceChildren(await tabs[n]()); };
  Object.keys(tabs).forEach((n) => nav.append(h('button', { onclick: () => ir(n) }, n)));
  const url = `${location.origin}/k/${yo.empresa.slug}`;
  app.replaceChildren(
    h('div', { class: 'row' }, h('h1', { style: 'flex:1' }, yo.empresa.nombre),
      h('button', { class: 'sec', onclick: async () => { await api('logout', 'POST', {}); login(); } }, 'Salir')),
    h('div', { class: 'card' }, h('b', {}, 'Liga de registro (tablet / celular): '), h('a', { href: url, target: '_blank' }, url)),
    nav, cont);
  ir('Empleados');
}

async function vEmpleados() {
  const lista = await api('empleados');
  const msg = h('p');
  const f = h('form', { class: 'row', onsubmit: async (e) => {
    e.preventDefault();
    try { await api('empleados', 'POST', { nombre: f.nombre.value, codigo: f.codigo.value, pin: f.pin.value }); inicio(); }
    catch (x) { msg.className = 'err'; msg.textContent = x.message; } } },
    h('input', { name: 'nombre', placeholder: 'Nombre completo', required: '' }), h('input', { name: 'codigo', placeholder: 'Código', size: 8, required: '' }),
    h('input', { name: 'pin', placeholder: 'PIN (4-8 dígitos)', inputmode: 'numeric', size: 14, required: '' }), h('button', {}, 'Agregar'));
  return h('div', { class: 'card' }, h('h2', {}, 'Empleados'), f, msg,
    tabla(['Código', 'Nombre', 'Estado', ''], lista, (e) => h('tr', {}, h('td', {}, e.codigo), h('td', {}, e.nombre), h('td', {}, e.activo ? 'Activo' : 'Inactivo'),
      h('td', {},
        h('button', { class: 'sec', onclick: async () => { const pin = prompt(`Nuevo PIN para ${e.nombre}`); if (pin) { try { await api(`empleados/${e.id}/pin`, 'POST', { pin }); alert('PIN actualizado'); } catch (x) { alert(x.message); } } } }, 'Cambiar PIN'), ' ',
        h('button', { class: 'sec', onclick: async () => { await api(`empleados/${e.id}/activo`, 'POST', { activo: !e.activo }); inicio(); } }, e.activo ? 'Desactivar' : 'Activar')))));
}

async function vRegistros() {
  const desde = h('input', { type: 'date', value: hace(7) }), hasta = h('input', { type: 'date', value: hoy() });
  const out = h('div');
  const cargar = async () => {
    const regs = await api(`registros?desde=${desde.value}&hasta=${hasta.value}`);
    out.replaceChildren(tabla(['#', 'Empleado', 'Tipo', 'Fecha y hora', 'Origen', 'Motivo / autor', ''], regs, (r) =>
      h('tr', { class: r.anulado || r.tipo === 'anulacion' ? 'anulado' : '' }, h('td', {}, r.seq), h('td', {}, `${r.nombre} (${r.codigo})`),
        h('td', {}, r.tipo === 'anulacion' ? `anula #${r.anula_id}` : r.tipo), h('td', {}, fmt(r.ts)), h('td', {}, r.origen),
        h('td', {}, [r.motivo, r.autor].filter(Boolean).join(' · ')),
        h('td', {}, r.tipo !== 'anulacion' && !r.anulado ? h('button', { class: 'sec', onclick: async () => {
          const motivo = prompt('Motivo de la anulación (obligatorio)'); if (!motivo) return;
          try { await api('anulaciones', 'POST', { registro_id: r.id, motivo }); cargar(); } catch (x) { alert(x.message); } } }, 'Anular') : ''))));
  };
  const emps = await api('empleados');
  const fe = h('select', { name: 'empleado_id' }, emps.map((e) => h('option', { value: e.id }, `${e.nombre} (${e.codigo})`)));
  const ft = h('select', { name: 'tipo' }, h('option', { value: 'entrada' }, 'entrada'), h('option', { value: 'salida' }, 'salida'));
  const fd = h('input', { type: 'datetime-local', required: '' }), fm = h('input', { placeholder: 'Motivo (obligatorio)', required: '', size: 30 });
  const corr = h('form', { class: 'row', onsubmit: async (e) => {
    e.preventDefault();
    try { await api('correcciones', 'POST', { empleado_id: +fe.value, tipo: ft.value, ts: new Date(fd.value).toISOString(), motivo: fm.value }); fm.value = ''; cargar(); }
    catch (x) { alert(x.message); } } }, fe, ft, fd, fm, h('button', {}, 'Agregar registro omitido'));
  desde.onchange = hasta.onchange = cargar; cargar();
  return h('div', {}, h('div', { class: 'card' }, h('h2', {}, 'Registros'), h('div', { class: 'row' }, 'Del ', desde, ' al ', hasta), out),
    h('div', { class: 'card' }, h('h2', {}, 'Corrección manual'), h('p', { class: 'mut' }, 'No se edita ni se borra nada: la corrección queda como un registro nuevo con motivo y autor.'), corr));
}

async function vReporte() {
  const desde = h('input', { type: 'date', value: hace(14) }), hasta = h('input', { type: 'date', value: hoy() });
  const out = h('div');
  const cargar = async () => {
    const f = await api(`reporte?desde=${desde.value}&hasta=${hasta.value}`);
    out.replaceChildren(tabla(['Fecha', 'Empleado', 'Entrada', 'Salida', 'Horas', ''], f, (r) => h('tr', {}, h('td', {}, r.fecha), h('td', {}, r.nombre),
      h('td', {}, r.entrada || '—'), h('td', {}, r.salida || '—'), h('td', {}, r.horas.toFixed(2)), h('td', { class: 'err' }, r.incompleto ? 'Incompleto' : ''))));
  };
  desde.onchange = hasta.onchange = cargar; cargar();
  return h('div', { class: 'card' }, h('h2', {}, 'Reporte de horas'),
    h('div', { class: 'row' }, 'Del ', desde, ' al ', hasta,
      h('a', { href: '#', onclick: (e) => { e.preventDefault(); location.href = `/api/admin/reporte?formato=csv&desde=${desde.value}&hasta=${hasta.value}`; } }, 'Descargar CSV (Excel)')), out);
}

async function vIntegridad() {
  const v = await api('verificar');
  return h('div', { class: 'card' }, h('h2', {}, 'Integridad de la bitácora'),
    v.ok ? h('p', { class: 'ok' }, `✔ ${v.registros} registros verificados. La cadena no ha sido alterada.`)
         : h('p', { class: 'err' }, `✖ Se detectó una alteración en el registro #${v.falla_en_seq}.`),
    v.ok && v.ultimo_hash ? h('p', { class: 'mut' }, `Último hash: ${v.ultimo_hash}`) : null,
    h('p', { class: 'mut' }, 'Cada registro incluye el hash del anterior. Guarda el último hash periódicamente (por ejemplo, en el correo de la empresa) para poder demostrar el estado de la bitácora en una auditoría.'));
}

inicio().catch(() => login());
