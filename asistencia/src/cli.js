import { openDb } from './db.js';
import { crearServicio } from './service.js';

const [cmd, ...a] = process.argv.slice(2);
const svc = crearServicio(openDb());

if (cmd === 'crear-empresa' && a.length >= 4) {
  const [nombre, slug, email, password] = a;
  const id = svc.crearEmpresa({ nombre, slug, email, password });
  console.log(`Empresa creada (id ${id}).\n  Kiosco/celular: /k/${slug}\n  Panel admin:    /   (usuario ${email})`);
} else {
  console.log('Uso: node src/cli.js crear-empresa "<Nombre>" <slug> <email> <contraseña-mín-10>');
  process.exit(1);
}
