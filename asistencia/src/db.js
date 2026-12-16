import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS empresas (
  id INTEGER PRIMARY KEY,
  nombre TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  zona_horaria TEXT NOT NULL DEFAULT 'America/Mexico_City',
  pide_ubicacion INTEGER NOT NULL DEFAULT 0,
  creada TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS admins (
  id INTEGER PRIMARY KEY,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id),
  email TEXT NOT NULL UNIQUE,
  pass_hash TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sesiones (
  token_hash TEXT PRIMARY KEY,
  admin_id INTEGER NOT NULL REFERENCES admins(id),
  expira TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS empleados (
  id INTEGER PRIMARY KEY,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id),
  nombre TEXT NOT NULL,
  codigo TEXT NOT NULL,
  pin_hash TEXT NOT NULL,
  activo INTEGER NOT NULL DEFAULT 1,
  creado TEXT NOT NULL,
  UNIQUE (empresa_id, codigo)
);

CREATE TABLE IF NOT EXISTS sucursales (
  id INTEGER PRIMARY KEY,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id),
  nombre TEXT NOT NULL,
  slug TEXT NOT NULL,
  UNIQUE (empresa_id, slug)
);

-- Bitácora de SOLO INSERCIÓN. Las correcciones son nuevos renglones.
CREATE TABLE IF NOT EXISTS registros (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id),
  seq INTEGER NOT NULL,
  empleado_id INTEGER NOT NULL REFERENCES empleados(id),
  sucursal_id INTEGER NOT NULL REFERENCES sucursales(id),
  tipo TEXT NOT NULL CHECK (tipo IN ('entrada','salida','anulacion')),
  ts TEXT NOT NULL,                 -- UTC ISO-8601
  origen TEXT NOT NULL CHECK (origen IN ('kiosco','correccion')),
  anula_id INTEGER REFERENCES registros(id),
  motivo TEXT,
  autor TEXT,
  lat REAL,
  lon REAL,
  hash_prev TEXT NOT NULL,
  hash TEXT NOT NULL,
  UNIQUE (empresa_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_registros_emp ON registros (empresa_id, empleado_id, ts);

CREATE TRIGGER IF NOT EXISTS registros_no_update BEFORE UPDATE ON registros
BEGIN SELECT RAISE(ABORT, 'registros es de solo insercion'); END;
CREATE TRIGGER IF NOT EXISTS registros_no_delete BEFORE DELETE ON registros
BEGIN SELECT RAISE(ABORT, 'registros es de solo insercion'); END;
`;

export function openDb(file = process.env.DB_FILE || './asistencia.db') {
  const db = new DatabaseSync(file);
  db.exec(SCHEMA);
  return db;
}
