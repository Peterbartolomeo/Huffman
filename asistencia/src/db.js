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
  extra_tope_diario REAL NOT NULL DEFAULT 3,
  extra_dias_semana INTEGER NOT NULL DEFAULT 3,
  extra_tope_semanal REAL NOT NULL DEFAULT 9,
  mult_doble REAL NOT NULL DEFAULT 2,
  mult_triple REAL NOT NULL DEFAULT 3,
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
  salario_diario REAL,
  horas_jornada REAL NOT NULL DEFAULT 8,
  horas_semana REAL,
  descanso_min INTEGER NOT NULL DEFAULT 0,
  id_biometrico TEXT,              -- ID del empleado en el checador (si difiere de su código)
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

-- Checadores externos (huella, rostro, etc.) que envían marcajes por API.
CREATE TABLE IF NOT EXISTS dispositivos (
  id INTEGER PRIMARY KEY,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id),
  sucursal_id INTEGER NOT NULL REFERENCES sucursales(id),
  nombre TEXT NOT NULL,
  tipo TEXT NOT NULL DEFAULT 'huella',
  token_hash TEXT NOT NULL UNIQUE,
  activo INTEGER NOT NULL DEFAULT 1,
  ultimo_contacto TEXT,
  deriva_seg INTEGER,              -- diferencia reportada entre el reloj del equipo y el servidor
  creado TEXT NOT NULL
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
  origen TEXT NOT NULL CHECK (origen IN ('kiosco','correccion','dispositivo')),
  anula_id INTEGER REFERENCES registros(id),
  motivo TEXT,
  autor TEXT,
  lat REAL,
  lon REAL,
  dispositivo_id INTEGER REFERENCES dispositivos(id),
  ref_externa TEXT,                -- ID del evento en el equipo (evita duplicados al reintentar)
  ts_recepcion TEXT,               -- cuándo lo recibió el servidor
  hash_prev TEXT NOT NULL,
  hash TEXT NOT NULL,
  UNIQUE (empresa_id, seq)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_registros_ref ON registros (empresa_id, dispositivo_id, ref_externa) WHERE ref_externa IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_registros_emp ON registros (empresa_id, empleado_id, ts);

CREATE TRIGGER IF NOT EXISTS registros_no_update BEFORE UPDATE ON registros
BEGIN SELECT RAISE(ABORT, 'registros es de solo insercion'); END;
CREATE TRIGGER IF NOT EXISTS registros_no_delete BEFORE DELETE ON registros
BEGIN SELECT RAISE(ABORT, 'registros es de solo insercion'); END;
`;

export function openDb(file = process.env.DB_FILE || './asistencia.db') {
  const db = new DatabaseSync(file);
  db.exec(SCHEMA);
  // Migración simple para bases creadas antes de agregar horas extra.
  const agregar = (tabla, col, def) => {
    if (!db.prepare(`PRAGMA table_info(${tabla})`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE ${tabla} ADD COLUMN ${col} ${def}`);
  };
  agregar('empleados', 'salario_diario', 'REAL');
  agregar('empleados', 'horas_jornada', 'REAL NOT NULL DEFAULT 8');
  agregar('empleados', 'horas_semana', 'REAL');
  agregar('empleados', 'descanso_min', 'INTEGER NOT NULL DEFAULT 0');
  agregar('empresas', 'extra_tope_diario', 'REAL NOT NULL DEFAULT 3');
  agregar('empresas', 'extra_dias_semana', 'INTEGER NOT NULL DEFAULT 3');
  agregar('empresas', 'extra_tope_semanal', 'REAL NOT NULL DEFAULT 9');
  agregar('empresas', 'mult_doble', 'REAL NOT NULL DEFAULT 2');
  agregar('empresas', 'mult_triple', 'REAL NOT NULL DEFAULT 3');
  agregar('empleados', 'id_biometrico', 'TEXT');
  agregar('registros', 'dispositivo_id', 'INTEGER');
  agregar('registros', 'ref_externa', 'TEXT');
  agregar('registros', 'ts_recepcion', 'TEXT');
  return db;
}
