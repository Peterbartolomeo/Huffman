import { randomInt } from 'node:crypto';
import { hashSecret, verifySecret, token, sha256 } from './crypto.js';
import { calcularSemana, CONFIG_EXTRA } from './extras.js';
import { crearXlsx } from './xlsx.js';

const GENESIS = '0'.repeat(64);
const SESION_HORAS = 12;
const ANTIREBOTE_SEG = 60;       // evita doble marcaje accidental
const MAX_INTENTOS = 5;
const BLOQUEO_MIN = 5;

export class Error400 extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

const ahora = () => new Date().toISOString();

// ---------- Hash encadenado ----------
function calcularHash(r) {
  return sha256([
    r.hash_prev, r.seq, r.empresa_id, r.empleado_id, r.sucursal_id, r.tipo, r.ts, r.origen,
    r.anula_id ?? '', r.motivo ?? '', r.autor ?? '', r.lat ?? '', r.lon ?? '',
    // Los registros de checador incluyen su origen en la cadena; los demás conservan el formato original.
    ...(r.dispositivo_id != null ? [`d${r.dispositivo_id}`, r.ref_externa ?? '', r.ts_recepcion ?? ''] : []),
  ].join('|'));
}

export function crearServicio(db) {
  const intentos = new Map(); // clave -> {n, hasta}

  function insertarRegistro(r) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const last = db.prepare('SELECT seq, hash FROM registros WHERE empresa_id = ? ORDER BY seq DESC LIMIT 1').get(r.empresa_id);
      const row = { ...r, seq: (last?.seq ?? 0) + 1, hash_prev: last?.hash ?? GENESIS };
      row.hash = calcularHash(row);
      const info = db.prepare(`INSERT INTO registros
        (empresa_id, seq, empleado_id, sucursal_id, tipo, ts, origen, anula_id, motivo, autor, lat, lon, dispositivo_id, ref_externa, ts_recepcion, hash_prev, hash)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        row.empresa_id, row.seq, row.empleado_id, row.sucursal_id, row.tipo, row.ts, row.origen,
        row.anula_id ?? null, row.motivo ?? null, row.autor ?? null, row.lat ?? null, row.lon ?? null,
        row.dispositivo_id ?? null, row.ref_externa ?? null, row.ts_recepcion ?? null, row.hash_prev, row.hash);
      db.exec('COMMIT');
      return { ...row, id: Number(info.lastInsertRowid) };
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }

  // Registros vigentes de un empleado (sin anulados), ordenados por tiempo.
  function vigentes(empresaId, empleadoId, desdeIso, hastaIso) {
    const filas = db.prepare(`
      SELECT * FROM registros WHERE empresa_id = ? AND tipo IN ('entrada','salida')
        AND (? IS NULL OR empleado_id = ?) AND ts >= ? AND ts <= ?
        AND id NOT IN (SELECT anula_id FROM registros WHERE empresa_id = ? AND tipo = 'anulacion')
      ORDER BY ts, id`).all(empresaId, empleadoId ?? null, empleadoId ?? null, desdeIso, hastaIso, empresaId);
    return filas;
  }

  return {
    // ---------- Empresas / admins ----------
    crearEmpresa({ nombre, slug, email, password, zona_horaria = 'America/Mexico_City', pide_ubicacion = 0, sucursales = [{ nombre: 'Principal', slug: 'principal' }] }) {
      if (!nombre || !/^[a-z0-9-]{3,40}$/.test(slug || '')) throw new Error400('nombre y slug (a-z, 0-9, -) requeridos');
      if (!email || (password || '').length < 10) throw new Error400('email y contraseña (mín. 10 caracteres) requeridos');
      db.exec('BEGIN');
      try {
        const e = db.prepare('INSERT INTO empresas (nombre, slug, zona_horaria, pide_ubicacion, creada) VALUES (?,?,?,?,?)')
          .run(nombre, slug, zona_horaria, pide_ubicacion ? 1 : 0, ahora());
        db.prepare('INSERT INTO admins (empresa_id, email, pass_hash) VALUES (?,?,?)')
          .run(e.lastInsertRowid, email.toLowerCase(), hashSecret(password));
        for (const s of sucursales) {
          if (!s.nombre || !/^[a-z0-9-]{2,40}$/.test(s.slug || '')) throw new Error('sucursal inválida');
          db.prepare('INSERT INTO sucursales (empresa_id, nombre, slug) VALUES (?,?,?)').run(e.lastInsertRowid, s.nombre, s.slug);
        }
        db.exec('COMMIT');
        return Number(e.lastInsertRowid);
      } catch (err) { db.exec('ROLLBACK'); throw new Error400('slug o email ya existen'); }
    },

    // Alta pública de una empresa nueva (autoservicio). El slug se genera a partir del nombre.
    registrarEmpresa({ nombre, email, password }) {
      if (!nombre?.trim() || nombre.length > 80) throw new Error400('Nombre de empresa requerido');
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email || '')) throw new Error400('Correo inválido');
      if (db.prepare('SELECT 1 FROM admins WHERE email = ?').get(email.toLowerCase())) throw new Error400('Ya existe una cuenta con ese correo');
      const base = nombre.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'empresa';
      let slug = base.length >= 3 ? base : `${base}-mx`;
      while (db.prepare('SELECT 1 FROM empresas WHERE slug = ?').get(slug)) slug = `${base}-${randomInt(1000, 9999)}`.slice(0, 40);
      const id = this.crearEmpresa({ nombre: nombre.trim(), slug, email, password });
      return { id, slug };
    },

    empresaPorSlug(slug) {
      return db.prepare('SELECT id, nombre, slug, zona_horaria, pide_ubicacion FROM empresas WHERE slug = ?').get(slug);
    },

    // ---------- Sucursales ----------
    listarSucursales(empresaId) {
      return db.prepare('SELECT id, nombre, slug FROM sucursales WHERE empresa_id = ? ORDER BY nombre').all(empresaId);
    },
    crearSucursal(empresaId, { nombre, slug }) {
      if (!nombre?.trim() || !/^[a-z0-9-]{2,40}$/.test(slug || '')) throw new Error400('nombre y slug (a-z, 0-9, -) requeridos');
      try {
        return Number(db.prepare('INSERT INTO sucursales (empresa_id, nombre, slug) VALUES (?,?,?)').run(empresaId, nombre.trim(), slug).lastInsertRowid);
      } catch { throw new Error400('Ya existe una sucursal con ese slug'); }
    },

    // ---------- Sesión de admin ----------
    login(email, password) {
      const key = `login:${(email || '').toLowerCase()}`;
      this._checarBloqueo(key);
      const a = db.prepare('SELECT * FROM admins WHERE email = ?').get((email || '').toLowerCase());
      if (!a || !verifySecret(password || '', a.pass_hash)) {
        this._falla(key);
        throw new Error400('Credenciales inválidas', 401);
      }
      intentos.delete(key);
      const t = token();
      const expira = new Date(Date.now() + SESION_HORAS * 3600e3).toISOString();
      db.prepare('INSERT INTO sesiones (token_hash, admin_id, expira) VALUES (?,?,?)').run(sha256(t), a.id, expira);
      return t;
    },
    logout(t) { db.prepare('DELETE FROM sesiones WHERE token_hash = ?').run(sha256(t || '')); },
    adminPorSesion(t) {
      if (!t) return null;
      return db.prepare(`SELECT a.id, a.email, a.empresa_id FROM sesiones s JOIN admins a ON a.id = s.admin_id
        WHERE s.token_hash = ? AND s.expira > ?`).get(sha256(t), ahora()) || null;
    },

    _checarBloqueo(key) {
      const i = intentos.get(key);
      if (i && i.n >= MAX_INTENTOS && i.hasta > Date.now()) throw new Error400('Demasiados intentos. Espera unos minutos.', 429);
      if (i && i.hasta <= Date.now()) intentos.delete(key);
    },
    _falla(key) {
      const i = intentos.get(key) || { n: 0 };
      i.n += 1; i.hasta = Date.now() + BLOQUEO_MIN * 60e3;
      intentos.set(key, i);
    },

    // ---------- Empleados ----------
    listarEmpleados(empresaId) {
      return db.prepare('SELECT id, nombre, codigo, activo, salario_diario, horas_jornada, horas_semana, descanso_min, id_biometrico, creado FROM empleados WHERE empresa_id = ? ORDER BY nombre').all(empresaId);
    },
    crearEmpleado(empresaId, { nombre, codigo, pin, ...laboral }) {
      const l = validarLaboral(laboral);
      if (!nombre?.trim() || !/^[A-Za-z0-9]{1,12}$/.test(codigo || '')) throw new Error400('nombre y código (alfanumérico, máx 12) requeridos');
      if (!/^\d{4,8}$/.test(pin || '')) throw new Error400('El PIN debe tener de 4 a 8 dígitos');
      try {
        const r = db.prepare('INSERT INTO empleados (empresa_id, nombre, codigo, pin_hash, salario_diario, horas_jornada, horas_semana, descanso_min, creado) VALUES (?,?,?,?,?,?,?,?,?)')
          .run(empresaId, nombre.trim(), codigo, hashSecret(pin), l.salario_diario, l.horas_jornada, l.horas_semana, l.descanso_min, ahora());
        return Number(r.lastInsertRowid);
      } catch { throw new Error400('Ya existe un empleado con ese código'); }
    },
    // Datos para el cálculo de horas extra. Se guarda historial del cambio en la bitácora de auditoría.
    actualizarLaboral(empresaId, id, datos) {
      const l = validarLaboral(datos);
      const r = db.prepare('UPDATE empleados SET salario_diario = ?, horas_jornada = ?, horas_semana = ?, descanso_min = ? WHERE id = ? AND empresa_id = ?')
        .run(l.salario_diario, l.horas_jornada, l.horas_semana, l.descanso_min, id, empresaId);
      if (!r.changes) throw new Error400('Empleado no encontrado', 404);
    },
    cambiarPin(empresaId, id, pin) {
      if (!/^\d{4,8}$/.test(pin || '')) throw new Error400('El PIN debe tener de 4 a 8 dígitos');
      const r = db.prepare('UPDATE empleados SET pin_hash = ? WHERE id = ? AND empresa_id = ?').run(hashSecret(pin), id, empresaId);
      if (!r.changes) throw new Error400('Empleado no encontrado', 404);
    },
    // Los empleados nunca se borran: se desactivan (su historial debe conservarse).
    setActivo(empresaId, id, activo) {
      const r = db.prepare('UPDATE empleados SET activo = ? WHERE id = ? AND empresa_id = ?').run(activo ? 1 : 0, id, empresaId);
      if (!r.changes) throw new Error400('Empleado no encontrado', 404);
    },

    // ---------- Marcaje ----------
    marcar(slug, sucursalSlug, { codigo, pin, lat, lon }) {
      const emp = this.empresaPorSlug(slug);
      if (!emp) throw new Error400('Empresa no encontrada', 404);
      const suc = db.prepare('SELECT id, nombre FROM sucursales WHERE empresa_id = ? AND slug = ?').get(emp.id, sucursalSlug);
      if (!suc) throw new Error400('Sucursal no encontrada', 404);
      const key = `pin:${emp.id}:${codigo}`;
      this._checarBloqueo(key);
      const e = db.prepare('SELECT * FROM empleados WHERE empresa_id = ? AND codigo = ? AND activo = 1').get(emp.id, String(codigo || ''));
      if (!e || !verifySecret(String(pin || ''), e.pin_hash)) {
        this._falla(key);
        throw new Error400('Código o PIN incorrectos', 401);
      }
      intentos.delete(key);

      const ultimo = db.prepare(`SELECT tipo, ts FROM registros WHERE empresa_id = ? AND empleado_id = ?
        AND tipo IN ('entrada','salida') AND id NOT IN (SELECT anula_id FROM registros WHERE anula_id IS NOT NULL AND empresa_id = ?)
        ORDER BY ts DESC, id DESC LIMIT 1`).get(emp.id, e.id, emp.id);
      if (ultimo && Date.now() - Date.parse(ultimo.ts) < ANTIREBOTE_SEG * 1000) {
        throw new Error400(`Ya marcaste hace menos de ${ANTIREBOTE_SEG} segundos`, 429);
      }
      const tipo = ultimo?.tipo === 'entrada' ? 'salida' : 'entrada';
      const geo = emp.pide_ubicacion && Number.isFinite(+lat) && Number.isFinite(+lon) ? { lat: +lat, lon: +lon } : {};
      const r = insertarRegistro({ empresa_id: emp.id, empleado_id: e.id, sucursal_id: suc.id, tipo, ts: ahora(), origen: 'kiosco', ...geo });
      return { nombre: e.nombre, sucursal: suc.nombre, tipo, ts: r.ts, zona_horaria: emp.zona_horaria };
    },

    // ---------- Correcciones (nunca editan: agregan) ----------
    corregir(empresaId, autor, { empleado_id, sucursal_id, tipo, ts, motivo }) {
      if (!['entrada', 'salida'].includes(tipo)) throw new Error400('tipo inválido');
      if (!motivo?.trim()) throw new Error400('El motivo es obligatorio');
      const t = new Date(ts);
      if (isNaN(t) || t > new Date()) throw new Error400('Fecha/hora inválida o futura');
      const e = db.prepare('SELECT id FROM empleados WHERE id = ? AND empresa_id = ?').get(empleado_id, empresaId);
      if (!e) throw new Error400('Empleado no encontrado', 404);
      const s = db.prepare('SELECT id FROM sucursales WHERE id = ? AND empresa_id = ?').get(sucursal_id, empresaId);
      if (!s) throw new Error400('Sucursal no encontrada', 404);
      return insertarRegistro({ empresa_id: empresaId, empleado_id: e.id, sucursal_id: s.id, tipo, ts: t.toISOString(), origen: 'correccion', motivo: motivo.trim(), autor });
    },
    anular(empresaId, autor, { registro_id, motivo }) {
      if (!motivo?.trim()) throw new Error400('El motivo es obligatorio');
      const r = db.prepare("SELECT * FROM registros WHERE id = ? AND empresa_id = ? AND tipo IN ('entrada','salida')").get(registro_id, empresaId);
      if (!r) throw new Error400('Registro no encontrado', 404);
      const ya = db.prepare("SELECT 1 FROM registros WHERE anula_id = ? AND tipo = 'anulacion'").get(r.id);
      if (ya) throw new Error400('Ese registro ya fue anulado');
      return insertarRegistro({ empresa_id: empresaId, empleado_id: r.empleado_id, sucursal_id: r.sucursal_id, tipo: 'anulacion', ts: ahora(), origen: 'correccion', anula_id: r.id, motivo: motivo.trim(), autor });
    },

    // ---------- Checadores externos (huella, rostro...) ----------
    listarDispositivos(empresaId) {
      return db.prepare(`SELECT d.id, d.nombre, d.tipo, d.activo, d.ultimo_contacto, d.deriva_seg, d.sucursal_id, s.nombre AS sucursal,
          (SELECT COUNT(*) FROM registros r WHERE r.dispositivo_id = d.id) AS eventos
        FROM dispositivos d JOIN sucursales s ON s.id = d.sucursal_id WHERE d.empresa_id = ? ORDER BY d.nombre`).all(empresaId);
    },
    crearDispositivo(empresaId, { nombre, sucursal_id, tipo = 'huella' }) {
      if (!nombre?.trim()) throw new Error400('Nombre requerido');
      if (!['huella', 'facial', 'tarjeta', 'otro'].includes(tipo)) throw new Error400('Tipo inválido');
      if (!db.prepare('SELECT 1 FROM sucursales WHERE id = ? AND empresa_id = ?').get(sucursal_id, empresaId)) throw new Error400('Sucursal no encontrada', 404);
      const t = `ck_${token()}`;
      const r = db.prepare('INSERT INTO dispositivos (empresa_id, sucursal_id, nombre, tipo, token_hash, creado) VALUES (?,?,?,?,?,?)')
        .run(empresaId, sucursal_id, nombre.trim(), tipo, sha256(t), ahora());
      return { id: Number(r.lastInsertRowid), token: t };   // el token solo se muestra esta vez
    },
    rotarTokenDispositivo(empresaId, id) {
      const t = `ck_${token()}`;
      const r = db.prepare('UPDATE dispositivos SET token_hash = ? WHERE id = ? AND empresa_id = ?').run(sha256(t), id, empresaId);
      if (!r.changes) throw new Error400('Dispositivo no encontrado', 404);
      return { token: t };
    },
    setDispositivoActivo(empresaId, id, activo) {
      const r = db.prepare('UPDATE dispositivos SET activo = ? WHERE id = ? AND empresa_id = ?').run(activo ? 1 : 0, id, empresaId);
      if (!r.changes) throw new Error400('Dispositivo no encontrado', 404);
    },
    dispositivoPorToken(t, ip = '') {
      const key = `tok:${ip}`;
      this._checarBloqueo(key);
      const d = t ? db.prepare('SELECT * FROM dispositivos WHERE token_hash = ? AND activo = 1').get(sha256(t)) : null;
      if (!d) { this._falla(key); throw new Error400('Token de dispositivo inválido', 401); }
      return d;
    },
    // ID con el que el empleado está dado de alta en el checador (si no es su mismo código).
    setIdBiometrico(empresaId, id, idb) {
      const v = idb === null || idb === '' || idb === undefined ? null : String(idb).trim();
      if (v !== null) {
        if (!/^[A-Za-z0-9._-]{1,32}$/.test(v)) throw new Error400('ID de checador inválido');
        if (db.prepare('SELECT 1 FROM empleados WHERE empresa_id = ? AND id != ? AND (id_biometrico = ? OR (id_biometrico IS NULL AND codigo = ?))').get(empresaId, id, v, v)) throw new Error400('Ese ID ya corresponde a otro empleado');
      }
      const r = db.prepare('UPDATE empleados SET id_biometrico = ? WHERE id = ? AND empresa_id = ?').run(v, id, empresaId);
      if (!r.changes) throw new Error400('Empleado no encontrado', 404);
    },

    // Recibe marcajes desde un checador. Idempotente: reenviar el mismo evento no lo duplica.
    recibirEventos(disp, { eventos, hora_dispositivo } = {}) {
      if (!Array.isArray(eventos) || !eventos.length) throw new Error400('eventos (arreglo) requerido');
      if (eventos.length > 500) throw new Error400('Máximo 500 eventos por envío', 413);
      const ahoraMs = Date.now();
      let deriva = null;
      if (hora_dispositivo) { const t = Date.parse(hora_dispositivo); if (!isNaN(t)) deriva = Math.round((t - ahoraMs) / 1000); }
      db.prepare('UPDATE dispositivos SET ultimo_contacto = ?, deriva_seg = COALESCE(?, deriva_seg) WHERE id = ?').run(ahora(), deriva, disp.id);

      const buscarEmp = (idx) => db.prepare('SELECT * FROM empleados WHERE empresa_id = ? AND activo = 1 AND id_biometrico = ?').get(disp.empresa_id, idx)
        || db.prepare('SELECT * FROM empleados WHERE empresa_id = ? AND activo = 1 AND id_biometrico IS NULL AND codigo = ?').get(disp.empresa_id, idx);
      const indexados = eventos.map((e, i) => ({ e: e ?? {}, i, t: Date.parse(e?.ts) }));
      indexados.sort((a, b) => (isNaN(a.t) ? 1 : isNaN(b.t) ? -1 : a.t - b.t));   // cronológico, para alternar bien entrada/salida
      const resultados = new Array(eventos.length);

      for (const { e, i, t } of indexados) {
        const res = (estado, extra = {}) => { resultados[i] = { estado, ...(e.evento_id != null ? { evento_id: e.evento_id } : {}), ...extra }; };
        const idx = e.id_empleado == null ? '' : String(e.id_empleado).trim();
        if (!idx) { res('error', { error: 'id_empleado requerido' }); continue; }
        if (isNaN(t)) { res('error', { error: 'ts inválido (usa ISO-8601 con zona, ej. 2027-01-04T08:01:00-06:00)' }); continue; }
        if (t > ahoraMs + 5 * 60e3) { res('error', { error: 'ts en el futuro' }); continue; }
        if (t < ahoraMs - 366 * 86400e3) { res('error', { error: 'ts demasiado antiguo (máx. 1 año)' }); continue; }
        const tipoPedido = e.tipo ?? 'auto';
        if (!['entrada', 'salida', 'auto'].includes(tipoPedido)) { res('error', { error: "tipo debe ser 'entrada', 'salida' o 'auto'" }); continue; }
        const emp = buscarEmp(idx);
        if (!emp) { res('error', { error: `Empleado '${idx}' no encontrado o inactivo` }); continue; }
        const iso = new Date(t).toISOString();
        const ref = e.evento_id != null ? String(e.evento_id).slice(0, 100) : sha256(`${idx}|${iso}`).slice(0, 32);
        if (db.prepare('SELECT 1 FROM registros WHERE empresa_id = ? AND dispositivo_id = ? AND ref_externa = ?').get(disp.empresa_id, disp.id, ref)) { res('duplicado'); continue; }
        let tipo = tipoPedido;
        if (tipo === 'auto') {
          const ult = db.prepare(`SELECT tipo, ts FROM registros WHERE empresa_id = ? AND empleado_id = ? AND tipo IN ('entrada','salida') AND ts <= ?
            AND id NOT IN (SELECT anula_id FROM registros WHERE anula_id IS NOT NULL AND empresa_id = ?) ORDER BY ts DESC, id DESC LIMIT 1`).get(disp.empresa_id, emp.id, iso, disp.empresa_id);
          if (ult && t - Date.parse(ult.ts) < ANTIREBOTE_SEG * 1000) { res('ignorado', { motivo: 'rebote: menos de 60 s del marcaje anterior' }); continue; }
          tipo = ult?.tipo === 'entrada' ? 'salida' : 'entrada';
        }
        const r = insertarRegistro({ empresa_id: disp.empresa_id, empleado_id: emp.id, sucursal_id: disp.sucursal_id, tipo, ts: iso, origen: 'dispositivo',
          dispositivo_id: disp.id, ref_externa: ref, ts_recepcion: ahora() });
        res('registrado', { id: r.id, empleado: emp.nombre, tipo });
      }
      return { recibidos: eventos.length, registrados: resultados.filter((r) => r.estado === 'registrado').length, resultados, hora_servidor: ahora(), deriva_seg: deriva };
    },

    // ---------- Excel automático de horas extra y pago ----------
    excelHorasExtra(empresaId, { desde, hasta }) {
      const he = this.horasExtra(empresaId, { desde, hasta });
      const dias = this.reporte(empresaId, { desde, hasta });
      const empresa = db.prepare('SELECT nombre FROM empresas WHERE id = ?').get(empresaId);
      const sal = new Map(db.prepare('SELECT id, salario_diario FROM empleados WHERE empresa_id = ?').all(empresaId).map((e) => [e.id, e.salario_diario]));

      const porEmp = new Map();
      for (const f of he.filas) {
        const a = porEmp.get(f.empleado_id) || { codigo: f.codigo, nombre: f.nombre, salario: sal.get(f.empleado_id), trab: 0, extra: 0, dobles: 0, triples: 0, costo: 0, sinSalario: false };
        a.trab += f.horas_trabajadas; a.extra += f.horas_extra; a.dobles += f.horas_dobles; a.triples += f.horas_triples;
        if (f.costo_extra == null) a.sinSalario = true; else a.costo += f.costo_extra;
        porEmp.set(f.empleado_id, a);
      }
      const r2 = (n) => Math.round(n * 100) / 100;
      const resumen = {
        nombre: 'Resumen a pagar',
        columnas: [{ titulo: 'Código', ancho: 10 }, { titulo: 'Empleado', ancho: 28 }, { titulo: 'Salario diario', formato: 'moneda', ancho: 15 },
          { titulo: 'Horas trabajadas', formato: 'decimal', ancho: 17 }, { titulo: 'Horas extra', formato: 'decimal', ancho: 13 },
          { titulo: `Horas al doble`, formato: 'decimal', ancho: 15 }, { titulo: `Horas al triple`, formato: 'decimal', ancho: 15 },
          { titulo: 'Monto horas extra a pagar', formato: 'moneda', ancho: 26 }, { titulo: 'Observación', ancho: 36 }],
        filas: [...porEmp.values()].sort((a, b) => a.nombre.localeCompare(b.nombre)).map((a) => [a.codigo, a.nombre, a.salario, r2(a.trab), r2(a.extra), r2(a.dobles), r2(a.triples), a.sinSalario ? null : r2(a.costo), a.sinSalario ? 'Falta salario diario: capturarlo para calcular el monto' : '']),
        totales: { etiqueta: 'Total', sumar: [3, 4, 5, 6, 7] },
      };
      const semanal = {
        nombre: 'Horas extra por semana',
        columnas: [{ titulo: 'Semana (lun)', ancho: 14 }, { titulo: 'Semana (dom)', ancho: 14 }, { titulo: 'Código', ancho: 10 }, { titulo: 'Empleado', ancho: 28 },
          { titulo: 'Horas trabajadas', formato: 'decimal', ancho: 17 }, { titulo: 'Horas extra', formato: 'decimal', ancho: 13 }, { titulo: 'Al doble', formato: 'decimal', ancho: 11 },
          { titulo: 'Al triple', formato: 'decimal', ancho: 11 }, { titulo: 'Valor hora', formato: 'moneda', ancho: 13 }, { titulo: 'Monto a pagar', formato: 'moneda', ancho: 16 }, { titulo: 'Alertas', ancho: 70 }],
        filas: he.filas.map((f) => [f.semana_inicio, f.semana_fin, f.codigo, f.nombre, f.horas_trabajadas, f.horas_extra, f.horas_dobles, f.horas_triples, f.tarifa_hora, f.costo_extra, f.alertas.join(' | ')]),
        totales: { etiqueta: 'Total', sumar: [4, 5, 6, 7, 9] },
      };
      const diario = {
        nombre: 'Asistencia diaria',
        columnas: [{ titulo: 'Fecha', ancho: 12 }, { titulo: 'Código', ancho: 10 }, { titulo: 'Empleado', ancho: 28 }, { titulo: 'Sucursal', ancho: 20 }, { titulo: 'Entrada', ancho: 10 },
          { titulo: 'Salida', ancho: 10 }, { titulo: 'Horas', formato: 'decimal', ancho: 10 }, { titulo: 'Incompleto', ancho: 12 }],
        filas: dias.map((d) => [d.fecha, d.codigo, d.nombre, d.sucursal, d.entrada, d.salida, d.horas, d.incompleto ? 'Sí' : '']),
        totales: { etiqueta: 'Total', sumar: [6] },
      };
      const c = he.config;
      const notas = {
        nombre: 'Notas',
        columnas: [{ titulo: 'Notas', ancho: 120 }],
        filas: [[`Empresa: ${empresa.nombre}`], [`Periodo solicitado: ${desde} a ${hasta}`],
          ['Las semanas se muestran completas (lunes a domingo), aunque el periodo empiece o termine a media semana.'],
          [`Parámetros usados: hasta ${c.extra_tope_semanal} h extra por semana a ×${c.mult_doble}; el excedente a ×${c.mult_triple}. Límites de aviso: ${c.extra_tope_diario} h extra por día y ${c.extra_dias_semana} días por semana.`],
          ['Monto a pagar = valor de la hora (salario diario ÷ horas de jornada) × horas × multiplicador. Es el pago total de las horas extra.'],
          ['No incluye cuotas patronales, ni el efecto en aguinaldo, vacaciones, PTU o impuestos.'],
          ['Los límites legales deben confirmarse con tu contador o abogado laboral; pueden cambiar con los lineamientos de la reforma.'],
          [`Generado: ${ahora()}`]],
      };
      return crearXlsx([resumen, semanal, diario, notas]);
    },

    // ---------- Horas extra y costo ----------
    configExtra(empresaId) {
      return db.prepare('SELECT extra_tope_diario, extra_dias_semana, extra_tope_semanal, mult_doble, mult_triple FROM empresas WHERE id = ?').get(empresaId);
    },
    guardarConfigExtra(empresaId, b) {
      const n = (v, min, max, nombre) => { const x = Number(v); if (!Number.isFinite(x) || x < min || x > max) throw new Error400(`${nombre} inválido`); return x; };
      const c = {
        extra_tope_diario: n(b.extra_tope_diario, 0, 12, 'Tope diario'),
        extra_dias_semana: n(b.extra_dias_semana, 0, 7, 'Días por semana'),
        extra_tope_semanal: n(b.extra_tope_semanal, 0, 40, 'Tope semanal'),
        mult_doble: n(b.mult_doble, 1, 5, 'Multiplicador doble'),
        mult_triple: n(b.mult_triple, 1, 6, 'Multiplicador triple'),
      };
      db.prepare('UPDATE empresas SET extra_tope_diario=?, extra_dias_semana=?, extra_tope_semanal=?, mult_doble=?, mult_triple=? WHERE id=?')
        .run(c.extra_tope_diario, c.extra_dias_semana, c.extra_tope_semanal, c.mult_doble, c.mult_triple, empresaId);
      return c;
    },

    // Horas extra por empleado y semana (lunes a domingo), con alertas y costo.
    horasExtra(empresaId, { desde, hasta }) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(desde || '') || !/^\d{4}-\d{2}-\d{2}$/.test(hasta || '')) throw new Error400('desde y hasta (YYYY-MM-DD) requeridos');
      const cfg = { ...CONFIG_EXTRA, ...this.configExtra(empresaId) };
      const ini = lunesDe(desde), fin = sumarDias(lunesDe(hasta), 6);
      const emps = new Map(db.prepare('SELECT * FROM empleados WHERE empresa_id = ?').all(empresaId).map((e) => [e.id, e]));
      const grupos = new Map();
      // Las horas se suman entre sucursales: el límite legal es por trabajador, no por centro de trabajo.
      for (const f of this.reporte(empresaId, { desde: ini, hasta: fin })) {
        const k = `${f.empleado_id}|${lunesDe(f.fecha)}`;
        if (!grupos.has(k)) grupos.set(k, []);
        grupos.get(k).push(f);
      }
      const filas = [];
      for (const [k, dias] of grupos) {
        const [eid, semana] = k.split('|');
        const e = emps.get(+eid);
        const c = calcularSemana(dias.sort((a, b) => a.fecha.localeCompare(b.fecha)), e, cfg);
        filas.push({ empleado_id: e.id, nombre: e.nombre, codigo: e.codigo, semana_inicio: semana, semana_fin: sumarDias(semana, 6), ...c });
      }
      filas.sort((a, b) => a.semana_inicio.localeCompare(b.semana_inicio) || a.nombre.localeCompare(b.nombre));
      const suma = (campo) => filas.reduce((a, f) => a + (f[campo] || 0), 0);
      return {
        config: cfg,
        filas,
        totales: { horas_extra: +suma('horas_extra').toFixed(2), horas_dobles: +suma('horas_dobles').toFixed(2), horas_triples: +suma('horas_triples').toFixed(2), costo_extra: +suma('costo_extra').toFixed(2), sin_salario: filas.filter((f) => f.costo_extra == null).length },
      };
    },

    // ---------- Consultas ----------
    listarRegistros(empresaId, { desde, hasta, sucursal_id }) {
      const [d, h] = rangoUtc(desde, hasta);
      return db.prepare(`SELECT r.id, r.seq, r.empleado_id, e.nombre, e.codigo, s.nombre AS sucursal, r.tipo, r.ts, r.origen, r.anula_id, r.motivo, r.autor,
          EXISTS (SELECT 1 FROM registros a WHERE a.anula_id = r.id AND a.tipo = 'anulacion') AS anulado
        FROM registros r JOIN empleados e ON e.id = r.empleado_id JOIN sucursales s ON s.id = r.sucursal_id
        WHERE r.empresa_id = ? AND r.ts >= ? AND r.ts <= ? AND (? IS NULL OR r.sucursal_id = ?)
        ORDER BY r.ts DESC, r.id DESC LIMIT 2000`).all(empresaId, d, h, sucursal_id ? +sucursal_id : null, sucursal_id ? +sucursal_id : null);
    },

    // Horas por empleado y día (entrada→salida emparejadas; la jornada cuenta en el día de la entrada).
    reporte(empresaId, { desde, hasta, sucursal_id }) {
      const sucNombre = new Map(db.prepare('SELECT id, nombre FROM sucursales WHERE empresa_id = ?').all(empresaId).map((s) => [s.id, s.nombre]));
      const emp = db.prepare('SELECT zona_horaria FROM empresas WHERE id = ?').get(empresaId);
      const tz = emp.zona_horaria;
      const [dUtc, hUtc] = rangoUtc(desde, hasta, 1);
      const fecha = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
      const hora = new Intl.DateTimeFormat('es-MX', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false });
      const filas = [];
      for (const e of db.prepare('SELECT id, nombre, codigo FROM empleados WHERE empresa_id = ? ORDER BY nombre').all(empresaId)) {
        const dias = new Map();
        const dia = (f) => { if (!dias.has(f)) dias.set(f, { fecha: f, sucursal: null, sucursal_id: null, entrada: null, salida: null, minutos: 0, incompleto: false }); return dias.get(f); };
        const marca = (d, r) => { if (d.sucursal_id == null) { d.sucursal_id = r.sucursal_id; d.sucursal = sucNombre.get(r.sucursal_id); } else if (d.sucursal_id !== r.sucursal_id && !d.sucursal.includes(sucNombre.get(r.sucursal_id))) d.sucursal += ` → ${sucNombre.get(r.sucursal_id)}`; };
        let abierta = null;
        for (const r of vigentes(empresaId, e.id, dUtc, hUtc)) {
          const t = new Date(r.ts);
          if (r.tipo === 'entrada') {
            if (abierta) dia(fecha.format(new Date(abierta.ts))).incompleto = true;
            abierta = r;
            const d = dia(fecha.format(t)); d.entrada ??= hora.format(t); marca(d, r);
          } else if (abierta) {
            const d = dia(fecha.format(new Date(abierta.ts)));
            d.salida = hora.format(t); d.minutos += Math.round((t - new Date(abierta.ts)) / 60000); marca(d, r);
            abierta = null;
          } else {
            const d = dia(fecha.format(t)); d.salida = hora.format(t); d.incompleto = true; marca(d, r); // salida sin entrada
          }
        }
        if (abierta) dia(fecha.format(new Date(abierta.ts))).incompleto = true;
        for (const d of [...dias.values()].sort((a, b) => a.fecha.localeCompare(b.fecha))) {
          if (d.fecha >= desde && d.fecha <= hasta && (!sucursal_id || d.sucursal_id === +sucursal_id)) {
            const { sucursal_id: _s, ...resto } = d;
            filas.push({ empleado_id: e.id, nombre: e.nombre, codigo: e.codigo, ...resto, horas: +(d.minutos / 60).toFixed(2) });
          }
        }
      }
      return filas;
    },

    // Recalcula toda la cadena; cualquier alteración directa a la base se detecta.
    verificarCadena(empresaId) {
      let prev = GENESIS, n = 0;
      for (const r of db.prepare('SELECT * FROM registros WHERE empresa_id = ? ORDER BY seq').iterate(empresaId)) {
        n++;
        if (r.seq !== n || r.hash_prev !== prev || r.hash !== calcularHash(r)) {
          return { ok: false, registros: n, falla_en_seq: r.seq };
        }
        prev = r.hash;
      }
      return { ok: true, registros: n, ultimo_hash: prev };
    },
  };
}

function validarLaboral(d = {}) {
  const num = (v, nombre, { min, max, nulo = false }) => {
    if (v === undefined || v === null || v === '') { if (nulo) return null; throw new Error400(`${nombre} requerido`); }
    const x = Number(v);
    if (!Number.isFinite(x) || x < min || x > max) throw new Error400(`${nombre} inválido`);
    return x;
  };
  return {
    salario_diario: num(d.salario_diario, 'Salario diario', { min: 1, max: 100000, nulo: true }),
    horas_jornada: num(d.horas_jornada ?? 8, 'Horas de jornada', { min: 1, max: 12 }),
    horas_semana: num(d.horas_semana, 'Horas por semana', { min: 1, max: 60, nulo: true }),
    descanso_min: num(d.descanso_min ?? 0, 'Descanso (min)', { min: 0, max: 240 }),
  };
}

const sumarDias = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const lunesDe = (iso) => sumarDias(iso, -((new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7));

function rangoUtc(desde, hasta, margenDias = 0) {
  const ok = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '');
  if (!ok(desde) || !ok(hasta)) throw new Error400('desde y hasta (YYYY-MM-DD) requeridos');
  const d = new Date(`${desde}T00:00:00Z`), h = new Date(`${hasta}T23:59:59Z`);
  d.setUTCDate(d.getUTCDate() - margenDias); h.setUTCDate(h.getUTCDate() + margenDias + 1);
  return [d.toISOString(), h.toISOString()];
}
