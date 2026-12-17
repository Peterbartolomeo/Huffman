import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { openDb } from './db.js';
import { crearServicio, Error400 } from './service.js';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };

const HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'",
};

const json = (res, status, body, extra = {}) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...HEADERS, ...extra });
  res.end(JSON.stringify(body));
};

async function leerJson(req) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > 100_000) throw new Error400('Cuerpo demasiado grande', 413); chunks.push(c); }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString()); } catch { throw new Error400('JSON inválido'); }
}

const cookie = (req, name) => (req.headers.cookie || '').split(/;\s*/).map((c) => c.split('=')).find(([k]) => k === name)?.[1];

function csv(filas) {
  if (!filas.length) return '';
  const cols = Object.keys(filas[0]);
  const esc = (v) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return '﻿' + [cols.join(','), ...filas.map((f) => cols.map((c) => esc(f[c])).join(','))].join('\n');
}

export function crearServidor(db = openDb()) {
  const svc = crearServicio(db);

  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    try {
      // ----- API pública del kiosco -----
      let m;
      if ((m = p.match(/^\/api\/kiosko\/([a-z0-9-]+)\/([a-z0-9-]+)$/)) && req.method === 'GET') {
        const e = svc.empresaPorSlug(m[1]);
        const s = e && svc.listarSucursales(e.id).find((x) => x.slug === m[2]);
        return s ? json(res, 200, { nombre: e.nombre, sucursal: s.nombre, pide_ubicacion: !!e.pide_ubicacion, zona_horaria: e.zona_horaria }) : json(res, 404, { error: 'Sucursal no encontrada' });
      }
      if ((m = p.match(/^\/api\/kiosko\/([a-z0-9-]+)\/([a-z0-9-]+)\/marcar$/)) && req.method === 'POST') {
        return json(res, 200, svc.marcar(m[1], m[2], await leerJson(req)));
      }

      // ----- Login -----
      if (p === '/api/admin/login' && req.method === 'POST') {
        const { email, password } = await leerJson(req);
        const t = svc.login(email, password);
        return json(res, 200, { ok: true }, { 'Set-Cookie': `sid=${t}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200${process.env.INSECURE_COOKIES ? '' : '; Secure'}` });
      }
      if (p === '/api/admin/logout' && req.method === 'POST') {
        svc.logout(cookie(req, 'sid'));
        return json(res, 200, { ok: true }, { 'Set-Cookie': 'sid=; HttpOnly; Path=/; Max-Age=0' });
      }

      // ----- API de administración (requiere sesión) -----
      if (p.startsWith('/api/admin/')) {
        const admin = svc.adminPorSesion(cookie(req, 'sid'));
        if (!admin) return json(res, 401, { error: 'No autenticado' });
        const eid = admin.empresa_id;
        const q = Object.fromEntries(url.searchParams);
        if (req.method === 'POST' && !(req.headers['content-type'] || '').includes('application/json')) return json(res, 415, { error: 'Content-Type debe ser application/json' });

        if (p === '/api/admin/yo' && req.method === 'GET') return json(res, 200, { email: admin.email, empresa: db.prepare('SELECT nombre, slug FROM empresas WHERE id = ?').get(eid) });
        if (p === '/api/admin/empleados' && req.method === 'GET') return json(res, 200, svc.listarEmpleados(eid));
        if (p === '/api/admin/empleados' && req.method === 'POST') return json(res, 201, { id: svc.crearEmpleado(eid, await leerJson(req)) });
        if ((m = p.match(/^\/api\/admin\/empleados\/(\d+)\/pin$/)) && req.method === 'POST') { svc.cambiarPin(eid, +m[1], (await leerJson(req)).pin); return json(res, 200, { ok: true }); }
        if ((m = p.match(/^\/api\/admin\/empleados\/(\d+)\/activo$/)) && req.method === 'POST') { svc.setActivo(eid, +m[1], (await leerJson(req)).activo); return json(res, 200, { ok: true }); }
        if (p === '/api/admin/sucursales' && req.method === 'GET') return json(res, 200, svc.listarSucursales(eid));
        if (p === '/api/admin/sucursales' && req.method === 'POST') return json(res, 201, { id: svc.crearSucursal(eid, await leerJson(req)) });
        if ((m = p.match(/^\/api\/admin\/empleados\/(\d+)\/laboral$/)) && req.method === 'POST') { svc.actualizarLaboral(eid, +m[1], await leerJson(req)); return json(res, 200, { ok: true }); }
        if (p === '/api/admin/config-extra' && req.method === 'GET') return json(res, 200, svc.configExtra(eid));
        if (p === '/api/admin/config-extra' && req.method === 'POST') return json(res, 200, svc.guardarConfigExtra(eid, await leerJson(req)));
        if (p === '/api/admin/horas-extra' && req.method === 'GET') {
          const r = svc.horasExtra(eid, q);
          if (q.formato === 'csv') {
            res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="horas_extra_${q.desde}_${q.hasta}.csv"`, ...HEADERS });
            return res.end(csv(r.filas.map((f) => ({ ...f, alertas: f.alertas.join(' | ') }))));
          }
          return json(res, 200, r);
        }
        if (p === '/api/admin/registros' && req.method === 'GET') return json(res, 200, svc.listarRegistros(eid, q));
        if (p === '/api/admin/correcciones' && req.method === 'POST') return json(res, 201, svc.corregir(eid, admin.email, await leerJson(req)));
        if (p === '/api/admin/anulaciones' && req.method === 'POST') return json(res, 201, svc.anular(eid, admin.email, await leerJson(req)));
        if (p === '/api/admin/verificar' && req.method === 'GET') return json(res, 200, svc.verificarCadena(eid));
        if (p === '/api/admin/reporte' && req.method === 'GET') {
          const filas = svc.reporte(eid, q);
          if (q.formato === 'csv') {
            res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="asistencia_${q.desde}_${q.hasta}.csv"`, ...HEADERS });
            return res.end(csv(filas));
          }
          return json(res, 200, filas);
        }
        return json(res, 404, { error: 'No encontrado' });
      }

      // ----- Estáticos -----
      if (req.method !== 'GET') return json(res, 405, { error: 'Método no permitido' });
      let file = p === '/' ? '/admin.html' : /^\/k\/[a-z0-9-]+\/[a-z0-9-]+$/.test(p) ? '/kiosk.html' : p;
      const full = path.normalize(path.join(PUBLIC, file));
      if (!full.startsWith(PUBLIC + path.sep)) return json(res, 403, { error: 'Prohibido' });
      try {
        const data = await readFile(full);
        res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream', ...HEADERS });
        return res.end(data);
      } catch { return json(res, 404, { error: 'No encontrado' }); }
    } catch (err) {
      if (err instanceof Error400) return json(res, err.status, { error: err.message });
      console.error(err);
      return json(res, 500, { error: 'Error interno' });
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = +process.env.PORT || 3000;
  crearServidor().listen(port, () => console.log(`Asistencia en http://localhost:${port}`));
}
