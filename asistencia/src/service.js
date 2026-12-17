import { hashSecret, verifySecret, token, sha256 } from './crypto.js';
import { calcularSemana, CONFIG_EXTRA } from './extras.js';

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
        (empresa_id, seq, empleado_id, sucursal_id, tipo, ts, origen, anula_id, motivo, autor, lat, lon, hash_prev, hash)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        row.empresa_id, row.seq, row.empleado_id, row.sucursal_id, row.tipo, row.ts, row.origen,
        row.anula_id ?? null, row.motivo ?? null, row.autor ?? null, row.lat ?? null, row.lon ?? null,
        row.hash_prev, row.hash);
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
      return db.prepare('SELECT id, nombre, codigo, activo, salario_diario, horas_jornada, horas_semana, descanso_min, creado FROM empleados WHERE empresa_id = ? ORDER BY nombre').all(empresaId);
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
