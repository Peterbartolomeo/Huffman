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

const dinero = (n) => n == null ? '—' : n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });
const selSucursal = (sucs, todas = true) => h('select', {}, todas ? h('option', { value: '' }, 'Todas las sucursales') : null, sucs.map((s) => h('option', { value: s.id }, s.nombre)));

async function vSucursales(empresaSlug) {
  const lista = await api('sucursales');
  const msg = h('p');
  const f = h('form', { class: 'row', onsubmit: async (e) => {
    e.preventDefault();
    try { await api('sucursales', 'POST', { nombre: f.nombre.value, slug: f.slug.value }); inicio(); }
    catch (x) { msg.className = 'err'; msg.textContent = x.message; } } },
    h('input', { name: 'nombre', placeholder: 'Nombre (ej. Sucursal Norte)', required: '' }),
    h('input', { name: 'slug', placeholder: 'slug (ej. norte)', pattern: '[a-z0-9-]{2,40}', required: '' }), h('button', {}, 'Agregar sucursal'));
  return h('div', { class: 'card' }, h('h2', {}, 'Sucursales'),
    h('p', { class: 'mut' }, 'Abre la liga de cada sucursal en su tablet (o guárdala como acceso directo en el celular). Un empleado puede marcar en cualquiera de ellas.'),
    tabla(['Sucursal', 'Liga de registro'], lista, (s) => { const u = `${location.origin}/k/${empresaSlug}/${s.slug}`; return h('tr', {}, h('td', {}, s.nombre), h('td', {}, h('a', { href: u, target: '_blank' }, u))); }),
    h('h2', { style: 'margin-top:16px' }, 'Nueva sucursal'), f, msg);
}

function login(msg) {
  app.replaceChildren(h('div', { class: 'card', style: 'max-width:380px;margin:40px auto' },
    h('h1', {}, 'Administración de asistencia'),
    h('form', { onsubmit: async (e) => { e.preventDefault(); try { await api('login', 'POST', { email: e.target.email.value, password: e.target.password.value }); inicio(); } catch (x) { login(x.message); } } },
      h('div', { class: 'row' }, h('input', { name: 'email', type: 'email', placeholder: 'Correo', required: '' })),
      h('div', { class: 'row' }, h('input', { name: 'password', type: 'password', placeholder: 'Contraseña', required: '' })),
      h('button', {}, 'Entrar'), ' ', h('a', { href: '/registro', style: 'margin-left:12px' }, 'Crear cuenta'), msg ? h('p', { class: 'err' }, msg) : null)));
}

async function inicio() {
  const yo = await api('yo'); if (!yo) return;
  const cont = h('div');
  const tabs = { Empleados: vEmpleados, Sucursales: () => vSucursales(yo.empresa.slug), Registros: vRegistros, Reporte: vReporte, 'Horas extra': vExtras, Checadores: vDispositivos, Integridad: vIntegridad };
  const nav = h('div', { class: 'row tabs' });
  const ir = async (n) => { [...nav.children].forEach((b) => b.classList.toggle('on', b.textContent === n)); cont.replaceChildren(await tabs[n]()); };
  Object.keys(tabs).forEach((n) => nav.append(h('button', { onclick: () => ir(n) }, n)));
  app.replaceChildren(
    h('div', { class: 'row' }, h('h1', { style: 'flex:1' }, yo.empresa.nombre),
      h('button', { class: 'sec', onclick: async () => { await api('logout', 'POST', {}); login(); } }, 'Salir')),
    nav, cont);
  ir('Empleados');
}

async function vEmpleados() {
  const lista = await api('empleados');
  const msg = h('p');
  const f = h('form', { class: 'row', onsubmit: async (e) => {
    e.preventDefault();
    try { await api('empleados', 'POST', { nombre: f.nombre.value, codigo: f.codigo.value, pin: f.pin.value, salario_diario: f.salario.value, horas_jornada: f.jornada.value || 8, descanso_min: f.descanso.value || 0 }); inicio(); }
    catch (x) { msg.className = 'err'; msg.textContent = x.message; } } },
    h('input', { name: 'nombre', placeholder: 'Nombre completo', required: '' }), h('input', { name: 'codigo', placeholder: 'Código', size: 8, required: '' }),
    h('input', { name: 'pin', placeholder: 'PIN (4-8 dígitos)', inputmode: 'numeric', size: 14, required: '' }),
    h('input', { name: 'salario', type: 'number', step: '0.01', min: '1', placeholder: 'Salario diario $', size: 12 }),
    h('input', { name: 'jornada', type: 'number', step: '0.5', min: '1', max: '12', placeholder: 'Horas/día (8)', size: 10 }),
    h('input', { name: 'descanso', type: 'number', min: '0', max: '240', placeholder: 'Descanso no pagado (min)', size: 14 }), h('button', {}, 'Agregar'));
  return h('div', { class: 'card' }, h('h2', {}, 'Empleados'), f, msg,
    tabla(['Código', 'Nombre', 'Salario diario', 'Jornada', 'ID en checador', 'Estado', ''], lista, (e) => h('tr', {}, h('td', {}, e.codigo), h('td', {}, e.nombre),
      h('td', {}, e.salario_diario ? dinero(e.salario_diario) : h('span', { class: 'err' }, 'Falta')), h('td', {}, `${e.horas_jornada} h/día${e.descanso_min ? ` · ${e.descanso_min} min descanso` : ''}`), h('td', { class: 'mut' }, e.id_biometrico || `${e.codigo} (igual al código)`), h('td', {}, e.activo ? 'Activo' : 'Inactivo'),
      h('td', {},
        h('button', { class: 'sec', onclick: async () => {
          const salario = prompt(`Salario diario de ${e.nombre} (pesos)`, e.salario_diario ?? ''); if (salario === null) return;
          const jornada = prompt('Horas de la jornada diaria', e.horas_jornada); if (jornada === null) return;
          const descanso = prompt('Minutos de descanso NO pagado por día (0 si no hay)', e.descanso_min); if (descanso === null) return;
          try { await api(`empleados/${e.id}/laboral`, 'POST', { salario_diario: salario, horas_jornada: jornada, horas_semana: e.horas_semana, descanso_min: descanso }); inicio(); } catch (x) { alert(x.message); } } }, 'Salario/jornada'), ' ',
        h('button', { class: 'sec', onclick: async () => {
          const v = prompt(`ID de ${e.nombre} en el checador de huella/rostro.\nDeja vacío para usar su código (${e.codigo}).`, e.id_biometrico ?? ''); if (v === null) return;
          try { await api(`empleados/${e.id}/id-biometrico`, 'POST', { id_biometrico: v }); inicio(); } catch (x) { alert(x.message); } } }, 'ID checador'), ' ',
        h('button', { class: 'sec', onclick: async () => { const pin = prompt(`Nuevo PIN para ${e.nombre}`); if (pin) { try { await api(`empleados/${e.id}/pin`, 'POST', { pin }); alert('PIN actualizado'); } catch (x) { alert(x.message); } } } }, 'Cambiar PIN'), ' ',
        h('button', { class: 'sec', onclick: async () => { await api(`empleados/${e.id}/activo`, 'POST', { activo: !e.activo }); inicio(); } }, e.activo ? 'Desactivar' : 'Activar')))));
}

async function vRegistros() {
  const desde = h('input', { type: 'date', value: hace(7) }), hasta = h('input', { type: 'date', value: hoy() });
  const sucs = await api('sucursales'); const fsuc = selSucursal(sucs);
  const out = h('div');
  const cargar = async () => {
    const regs = await api(`registros?desde=${desde.value}&hasta=${hasta.value}&sucursal_id=${fsuc.value}`);
    out.replaceChildren(tabla(['#', 'Empleado', 'Sucursal', 'Tipo', 'Fecha y hora', 'Origen', 'Motivo / autor', ''], regs, (r) =>
      h('tr', { class: r.anulado || r.tipo === 'anulacion' ? 'anulado' : '' }, h('td', {}, r.seq), h('td', {}, `${r.nombre} (${r.codigo})`), h('td', {}, r.sucursal),
        h('td', {}, r.tipo === 'anulacion' ? `anula #${r.anula_id}` : r.tipo), h('td', {}, fmt(r.ts)), h('td', {}, r.origen),
        h('td', {}, [r.motivo, r.autor].filter(Boolean).join(' · ')),
        h('td', {}, r.tipo !== 'anulacion' && !r.anulado ? h('button', { class: 'sec', onclick: async () => {
          const motivo = prompt('Motivo de la anulación (obligatorio)'); if (!motivo) return;
          try { await api('anulaciones', 'POST', { registro_id: r.id, motivo }); cargar(); } catch (x) { alert(x.message); } } }, 'Anular') : ''))));
  };
  const emps = await api('empleados');
  const fe = h('select', { name: 'empleado_id' }, emps.map((e) => h('option', { value: e.id }, `${e.nombre} (${e.codigo})`)));
  const fs = selSucursal(sucs, false);
  const ft = h('select', { name: 'tipo' }, h('option', { value: 'entrada' }, 'entrada'), h('option', { value: 'salida' }, 'salida'));
  const fd = h('input', { type: 'datetime-local', required: '' }), fm = h('input', { placeholder: 'Motivo (obligatorio)', required: '', size: 30 });
  const corr = h('form', { class: 'row', onsubmit: async (e) => {
    e.preventDefault();
    try { await api('correcciones', 'POST', { empleado_id: +fe.value, sucursal_id: +fs.value, tipo: ft.value, ts: new Date(fd.value).toISOString(), motivo: fm.value }); fm.value = ''; cargar(); }
    catch (x) { alert(x.message); } } }, fe, fs, ft, fd, fm, h('button', {}, 'Agregar registro omitido'));
  desde.onchange = hasta.onchange = fsuc.onchange = cargar; cargar();
  return h('div', {}, h('div', { class: 'card' }, h('h2', {}, 'Registros'), h('div', { class: 'row' }, 'Del ', desde, ' al ', hasta, fsuc), out),
    h('div', { class: 'card' }, h('h2', {}, 'Corrección manual'), h('p', { class: 'mut' }, 'No se edita ni se borra nada: la corrección queda como un registro nuevo con motivo y autor.'), corr));
}

async function vReporte() {
  const desde = h('input', { type: 'date', value: hace(14) }), hasta = h('input', { type: 'date', value: hoy() });
  const fsuc = selSucursal(await api('sucursales'));
  const out = h('div');
  const cargar = async () => {
    const f = await api(`reporte?desde=${desde.value}&hasta=${hasta.value}&sucursal_id=${fsuc.value}`);
    out.replaceChildren(tabla(['Fecha', 'Empleado', 'Sucursal', 'Entrada', 'Salida', 'Horas', ''], f, (r) => h('tr', {}, h('td', {}, r.fecha), h('td', {}, r.nombre), h('td', {}, r.sucursal || '—'),
      h('td', {}, r.entrada || '—'), h('td', {}, r.salida || '—'), h('td', {}, r.horas.toFixed(2)), h('td', { class: 'err' }, r.incompleto ? 'Incompleto' : ''))));
  };
  desde.onchange = hasta.onchange = fsuc.onchange = cargar; cargar();
  return h('div', { class: 'card' }, h('h2', {}, 'Reporte de horas'),
    h('div', { class: 'row' }, 'Del ', desde, ' al ', hasta, fsuc,
      h('a', { href: '#', onclick: (e) => { e.preventDefault(); location.href = `/api/admin/reporte?formato=csv&desde=${desde.value}&hasta=${hasta.value}&sucursal_id=${fsuc.value}`; } }, 'Descargar CSV (Excel)')), out);
}

async function vExtras() {
  const lunes = () => { const d = new Date(); d.setDate(d.getDate() - ((d.getDay() + 6) % 7) - 7); return d.toLocaleDateString('en-CA'); };
  const desde = h('input', { type: 'date', value: lunes() }), hasta = h('input', { type: 'date', value: hoy() });
  const out = h('div'), cfgBox = h('div');
  const cargar = async () => {
    const r = await api(`horas-extra?desde=${desde.value}&hasta=${hasta.value}`);
    const t = r.totales;
    out.replaceChildren(
      h('div', { class: 'row' }, h('b', {}, `Costo total de horas extra: ${dinero(t.costo_extra)}`),
        h('span', { class: 'mut' }, `${t.horas_extra} h extra (${t.horas_dobles} h al ×${r.config.mult_doble}, ${t.horas_triples} h al ×${r.config.mult_triple})`),
        t.sin_salario ? h('span', { class: 'err' }, `${t.sin_salario} semana(s) sin salario capturado`) : null),
      tabla(['Semana', 'Empleado', 'Trabajadas', 'Extra', 'Dobles', 'Triples', 'Costo', 'Alertas'], r.filas, (f) => h('tr', {},
        h('td', {}, `${f.semana_inicio} → ${f.semana_fin}`), h('td', {}, f.nombre), h('td', {}, f.horas_trabajadas), h('td', {}, f.horas_extra),
        h('td', {}, f.horas_dobles), h('td', { class: f.horas_triples ? 'err' : '' }, f.horas_triples), h('td', {}, dinero(f.costo_extra)),
        h('td', { class: f.alertas.length ? 'err' : 'mut' }, f.alertas.join(' · ') || '—'))));
  };
  const c = await api('config-extra');
  const campos = [['extra_tope_diario', 'Máx. horas extra por día'], ['extra_dias_semana', 'Máx. días con extra por semana'], ['extra_tope_semanal', 'Horas extra semanales al doble (después, triple)'], ['mult_doble', 'Multiplicador doble'], ['mult_triple', 'Multiplicador triple']];
  const fc = h('form', { class: 'row', onsubmit: async (e) => {
    e.preventDefault();
    try { await api('config-extra', 'POST', Object.fromEntries(campos.map(([k]) => [k, fc[k].value]))); alert('Configuración guardada'); cargar(); } catch (x) { alert(x.message); } } },
    campos.map(([k, et]) => h('label', { class: 'mut' }, et, ' ', h('input', { name: k, type: 'number', step: '0.5', value: c[k], style: 'width:80px' }))), h('button', {}, 'Guardar límites'));
  cfgBox.append(h('details', {}, h('summary', {}, 'Límites legales (configurables)'),
    h('p', { class: 'mut' }, 'Valores por defecto: 3 h extra por día, 3 días por semana, 9 h semanales al doble y el excedente al triple. Confírmalos con tu abogado o contador, porque la reforma puede cambiarlos.'), fc));
  desde.onchange = hasta.onchange = cargar; cargar();
  return h('div', { class: 'card' }, h('h2', {}, 'Horas extra y costo'),
    h('p', { class: 'mut' }, 'Se calcula por semana (lunes a domingo) con las horas registradas. Una semana siempre se muestra completa. El costo es el pago total de las horas extra (no incluye cuotas patronales).'),
    h('div', { class: 'row' }, 'Del ', desde, ' al ', hasta,
      h('button', { onclick: () => { location.href = `/api/admin/excel?desde=${desde.value}&hasta=${hasta.value}`; } }, 'Descargar Excel (.xlsx)'), ' ',
      h('a', { href: '#', onclick: (e) => { e.preventDefault(); location.href = `/api/admin/horas-extra?formato=csv&desde=${desde.value}&hasta=${hasta.value}`; } }, 'CSV')),
    cfgBox, out);
}

async function vDispositivos() {
  const [lista, sucs] = await Promise.all([api('dispositivos'), api('sucursales')]);
  const aviso = h('div');
  const mostrarToken = (token, nombre) => aviso.replaceChildren(h('div', { class: 'card', style: 'border-color:#0b6e4f' },
    h('b', {}, `Token de "${nombre}" — cópialo ahora, no se vuelve a mostrar`), h('pre', { style: 'white-space:pre-wrap;word-break:break-all;background:#f4f6f8;padding:8px;border-radius:8px' }, token),
    h('p', { class: 'mut' }, `Prueba de conexión: curl -H "Authorization: Bearer ${token}" ${location.origin}/api/dispositivos/ping`),
    h('p', { class: 'mut' }, 'Documentación para el instalador del equipo: ver API_DISPOSITIVOS.md.')));
  const fsuc = h('select', { name: 'sucursal_id' }, sucs.map((x) => h('option', { value: x.id }, x.nombre)));
  const ftipo = h('select', { name: 'tipo' }, ['huella', 'facial', 'tarjeta', 'otro'].map((t) => h('option', { value: t }, t)));
  const fn = h('input', { placeholder: 'Nombre (ej. Huella entrada Centro)', required: '', size: 30 });
  const f = h('form', { class: 'row', onsubmit: async (e) => {
    e.preventDefault();
    try { const d = await api('dispositivos', 'POST', { nombre: fn.value, sucursal_id: +fsuc.value, tipo: ftipo.value }); mostrarToken(d.token, fn.value); fn.value = ''; recargar(); } catch (x) { alert(x.message); } } },
    fn, fsuc, ftipo, h('button', {}, 'Agregar checador'));
  const cuerpo = h('div');
  const recargar = async () => {
    const l = await api('dispositivos');
    cuerpo.replaceChildren(tabla(['Checador', 'Sucursal', 'Tipo', 'Último contacto', 'Hora del equipo', 'Marcajes', 'Estado', ''], l, (d) => h('tr', {},
      h('td', {}, d.nombre), h('td', {}, d.sucursal), h('td', {}, d.tipo), h('td', {}, d.ultimo_contacto ? fmt(d.ultimo_contacto) : 'Nunca'),
      h('td', { class: d.deriva_seg != null && Math.abs(d.deriva_seg) > 120 ? 'err' : 'mut' }, d.deriva_seg == null ? '—' : Math.abs(d.deriva_seg) > 120 ? `Desfasado ${d.deriva_seg} s: ajústalo` : 'Correcta'),
      h('td', {}, d.eventos), h('td', {}, d.activo ? 'Activo' : 'Desactivado'),
      h('td', {}, h('button', { class: 'sec', onclick: async () => { if (confirm('Se generará un token nuevo y el actual dejará de funcionar. ¿Continuar?')) { const t = await api(`dispositivos/${d.id}/token`, 'POST', {}); mostrarToken(t.token, d.nombre); } } }, 'Nuevo token'), ' ',
        h('button', { class: 'sec', onclick: async () => { await api(`dispositivos/${d.id}/activo`, 'POST', { activo: !d.activo }); recargar(); } }, d.activo ? 'Desactivar' : 'Activar')))));
  };
  recargar();
  return h('div', {}, aviso, h('div', { class: 'card' }, h('h2', {}, 'Checadores de huella o rostro'),
    h('p', { class: 'mut' }, 'Cada equipo envía sus marcajes por API con su propio token. Registra a cada empleado en el equipo con su mismo código (o indica su ID en la pestaña Empleados) y el marcaje se vincula solo, con la misma bitácora inalterable y el cálculo de horas extra.'),
    f, cuerpo));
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
