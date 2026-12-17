import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../src/db.js';
import { crearServidor } from '../src/server.js';
import { crearServicio } from '../src/service.js';

let db, srv, base, cookie;
const post = (path, body, headers = {}) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
const adm = (path, method = 'GET', body) => fetch(base + '/api/admin/' + path, { method, headers: { 'Content-Type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined });

before(async () => {
  db = openDb(':memory:');
  const svc = crearServicio(db);
  svc.crearEmpresa({ nombre: 'Taller Demo', slug: 'demo', email: 'a@demo.mx', password: 'una-clave-larga-1', sucursales: [{ nombre: 'Centro', slug: 'centro' }, { nombre: 'Norte', slug: 'norte' }] });
  svc.crearEmpresa({ nombre: 'Otra SA', slug: 'otra', email: 'b@otra.mx', password: 'otra-clave-larga-2' });
  srv = crearServidor(db).listen(0);
  base = `http://localhost:${srv.address().port}`;
  const r = await post('/api/admin/login', { email: 'a@demo.mx', password: 'una-clave-larga-1' });
  cookie = r.headers.get('set-cookie').split(';')[0];
});
after(() => srv.close());

test('API de admin exige sesión', async () => {
  assert.equal((await fetch(base + '/api/admin/empleados')).status, 401);
});

test('login incorrecto se rechaza', async () => {
  assert.equal((await post('/api/admin/login', { email: 'a@demo.mx', password: 'mala' })).status, 401);
});

test('alta de empleado valida PIN y código duplicado', async () => {
  assert.equal((await adm('empleados', 'POST', { nombre: 'Ana', codigo: '101', pin: '12' })).status, 400);
  assert.equal((await adm('empleados', 'POST', { nombre: 'Ana López', codigo: '101', pin: '4821' })).status, 201);
  assert.equal((await adm('empleados', 'POST', { nombre: 'Otra Ana', codigo: '101', pin: '4821' })).status, 400);
  assert.equal((await adm('empleados', 'POST', { nombre: 'Luis Pérez', codigo: '102', pin: '7390' })).status, 201);
});

test('marcaje: entrada, antirebote y PIN incorrecto', async () => {
  const ok = await post('/api/kiosko/demo/centro/marcar', { codigo: '101', pin: '4821' });
  assert.equal(ok.status, 200);
  const d = await ok.json();
  assert.equal(d.tipo, 'entrada'); assert.equal(d.nombre, 'Ana López');
  assert.equal((await post('/api/kiosko/demo/centro/marcar', { codigo: '101', pin: '4821' })).status, 429, 'antirebote');
  assert.equal((await post('/api/kiosko/demo/centro/marcar', { codigo: '102', pin: '0000' })).status, 401);
  assert.equal((await post('/api/kiosko/noexiste/centro/marcar', { codigo: '1', pin: '1' })).status, 404);
});

test('bloqueo tras 5 PIN incorrectos', async () => {
  for (let i = 0; i < 5; i++) await post('/api/kiosko/demo/centro/marcar', { codigo: '102', pin: '1111' });
  assert.equal((await post('/api/kiosko/demo/centro/marcar', { codigo: '102', pin: '7390' })).status, 429);
});

test('correcciones, anulaciones y reporte de horas', async () => {
  const emps = await (await adm('empleados')).json();
  const luis = emps.find((e) => e.codigo === '102').id;
  const ayer = new Date(Date.now() - 24 * 3600e3);
  const at = (h) => { const d = new Date(ayer); d.setUTCHours(h, 0, 0, 0); return d.toISOString(); };

  assert.equal((await adm('correcciones', 'POST', { empleado_id: luis, sucursal_id: 1, tipo: 'entrada', ts: at(14), motivo: '' })).status, 400, 'motivo obligatorio');
  assert.equal((await adm('correcciones', 'POST', { empleado_id: luis, sucursal_id: 1, tipo: 'entrada', ts: at(14), motivo: 'Olvidó marcar' })).status, 201);
  const sal = await (await adm('correcciones', 'POST', { empleado_id: luis, sucursal_id: 2, tipo: 'salida', ts: at(22), motivo: 'Olvidó marcar' })).json();

  const f = new Date(at(14)).toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
  let rep = await (await adm(`reporte?desde=${f}&hasta=${f}`)).json();
  const fila = rep.find((r) => r.codigo === '102');
  assert.equal(fila.horas, 8); assert.equal(fila.incompleto, false);
  assert.equal(fila.sucursal, 'Centro → Norte', 'entró en una sucursal y salió en otra');
  const soloNorte = await (await adm(`reporte?desde=${f}&hasta=${f}&sucursal_id=2`)).json();
  assert.equal(soloNorte.filter((r) => r.codigo === '102').length, 0, 'el filtro usa la sucursal de la entrada');

  // Anular la salida deja la jornada incompleta; el renglón original sigue existiendo.
  assert.equal((await adm('anulaciones', 'POST', { registro_id: sal.id, motivo: 'Captura errónea' })).status, 201);
  assert.equal((await adm('anulaciones', 'POST', { registro_id: sal.id, motivo: 'otra vez' })).status, 400);
  rep = await (await adm(`reporte?desde=${f}&hasta=${f}`)).json();
  assert.equal(rep.find((r) => r.codigo === '102').incompleto, true);
  const regs = await (await adm(`registros?desde=${f}&hasta=${f}`)).json();
  assert.ok(regs.some((r) => r.id === sal.id && r.anulado), 'el registro anulado se conserva');
});

test('sucursales: alta, marcaje en otra sucursal y sucursal inexistente', async () => {
  assert.equal((await adm('sucursales', 'POST', { nombre: 'Sur', slug: 'sur' })).status, 201);
  assert.equal((await adm('sucursales', 'POST', { nombre: 'Sur', slug: 'sur' })).status, 400);
  assert.equal((await post('/api/kiosko/demo/fantasma/marcar', { codigo: '101', pin: '4821' })).status, 404);
  const suc = await (await adm('sucursales')).json();
  assert.deepEqual(suc.map((s) => s.slug).sort(), ['centro', 'norte', 'sur']);
  assert.equal((await adm('correcciones', 'POST', { empleado_id: 1, sucursal_id: 999, tipo: 'entrada', ts: new Date(Date.now() - 1000).toISOString(), motivo: 'x' })).status, 404);
});

test('horas extra por API: costo semanal con salario del empleado', async () => {
  assert.equal((await adm('empleados', 'POST', { nombre: 'Juan Pérez', codigo: '201', pin: '5555', salario_diario: 400, horas_jornada: 8, horas_semana: 48 })).status, 201);
  const emps = await (await adm('empleados')).json();
  const juan = emps.find((e) => e.codigo === '201');
  assert.equal(juan.salario_diario, 400);
  // Semana fija (lun 2026-11-02 a vie 2026-11-06): 5 días de 10 h. Entrada 08:00 local (14:00Z), salida 18:00 local (00:00Z).
  for (const d of ['02', '03', '04', '05', '06']) {
    const ent = new Date(`2026-11-${d}T14:00:00Z`), sal = new Date(ent.getTime() + 10 * 3600e3);
    await adm('correcciones', 'POST', { empleado_id: juan.id, sucursal_id: 1, tipo: 'entrada', ts: ent.toISOString(), motivo: 'prueba' });
    await adm('correcciones', 'POST', { empleado_id: juan.id, sucursal_id: 1, tipo: 'salida', ts: sal.toISOString(), motivo: 'prueba' });
  }
  const r = await (await adm('horas-extra?desde=2026-11-02&hasta=2026-11-08')).json();
  const f = r.filas.find((x) => x.codigo === '201');
  assert.equal(f.horas_trabajadas, 50); assert.equal(f.horas_extra, 10);
  assert.equal(f.horas_dobles, 9); assert.equal(f.horas_triples, 1);
  assert.equal(f.costo_extra, 1050);
  assert.ok(r.totales.costo_extra >= 1050);

  // cambiar el salario cambia el costo; los límites se pueden configurar
  assert.equal((await adm(`empleados/${juan.id}/laboral`, 'POST', { salario_diario: 800, horas_jornada: 8, horas_semana: 48 })).status, 200);
  assert.equal((await (await adm('horas-extra?desde=2026-11-02&hasta=2026-11-08')).json()).filas.find((x) => x.codigo === '201').costo_extra, 2100);
  assert.equal((await adm('config-extra', 'POST', { extra_tope_diario: 3, extra_dias_semana: 3, extra_tope_semanal: 12, mult_doble: 2, mult_triple: 3 })).status, 200);
  assert.equal((await (await adm('horas-extra?desde=2026-11-02&hasta=2026-11-08')).json()).filas.find((x) => x.codigo === '201').horas_triples, 0);
  assert.equal((await adm('config-extra', 'POST', { extra_tope_semanal: -1 })).status, 400);
  assert.equal((await adm(`empleados/${juan.id}/laboral`, 'POST', { salario_diario: -5 })).status, 400);
  const csv = await adm('horas-extra?desde=2026-11-02&hasta=2026-11-08&formato=csv');
  assert.match(csv.headers.get('content-type'), /text\/csv/);
});

test('exporta CSV', async () => {
  const hoy = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
  const r = await adm(`reporte?formato=csv&desde=2020-01-01&hasta=${hoy}`);
  assert.match(r.headers.get('content-type'), /text\/csv/);
  assert.match(await r.text(), /fecha|nombre/);
});

test('aislamiento entre empresas', async () => {
  const otra = await post('/api/admin/login', { email: 'b@otra.mx', password: 'otra-clave-larga-2' });
  const c2 = otra.headers.get('set-cookie').split(';')[0];
  const emps = await (await fetch(base + '/api/admin/empleados', { headers: { cookie: c2 } })).json();
  assert.deepEqual(emps, []);
  const luis = (await (await adm('empleados')).json())[1].id;
  const r = await fetch(base + '/api/admin/correcciones', { method: 'POST', headers: { 'Content-Type': 'application/json', cookie: c2 },
    body: JSON.stringify({ empleado_id: luis, sucursal_id: 1, tipo: 'entrada', ts: new Date(Date.now() - 1000).toISOString(), motivo: 'x' }) });
  assert.equal(r.status, 404);
});

test('la bitácora no se puede editar ni borrar, y la cadena se verifica', async () => {
  assert.throws(() => db.exec("UPDATE registros SET tipo = 'salida' WHERE id = 1"), /solo insercion/);
  assert.throws(() => db.exec('DELETE FROM registros WHERE id = 1'), /solo insercion/);
  const v = await (await adm('verificar')).json();
  assert.equal(v.ok, true, JSON.stringify(v)); assert.ok(v.registros >= 4);

  // Un atacante con acceso directo al archivo quita el trigger y manipula: se detecta.
  db.exec('DROP TRIGGER registros_no_update');
  db.exec("UPDATE registros SET ts = '2000-01-01T00:00:00.000Z' WHERE seq = 2 AND empresa_id = 1");
  const v2 = await (await adm('verificar')).json();
  assert.equal(v2.ok, false); assert.equal(v2.falla_en_seq, 2);
});

test('no sirve archivos fuera de public', async () => {
  const r = await fetch(base + '/..%2Fsrc%2Fserver.js');
  assert.notEqual(r.status, 200);
  assert.equal((await fetch(base + '/k/demo/centro')).status, 200);
});
