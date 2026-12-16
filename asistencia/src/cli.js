import { openDb } from './db.js';
import { crearServicio } from './service.js';

const [cmd, ...a] = process.argv.slice(2);
const svc = crearServicio(openDb());

if (cmd === 'crear-empresa' && a.length >= 4) {
  const [nombre, slug, email, password, ...sucs] = a;   // sucursales: "nombre:slug" ...
  const sucursales = sucs.length ? sucs.map((s) => { const [n, sl] = s.split(':'); return { nombre: n, slug: sl }; }) : undefined;
  const id = svc.crearEmpresa({ nombre, slug, email, password, sucursales });
  console.log(`Empresa creada (id ${id}).`);
  for (const s of svc.listarSucursales(id)) console.log(`  Registro ${s.nombre}: /k/${slug}/${s.slug}`);
  console.log(`  Panel admin: /   (usuario ${email})`);
} else {
  console.log('Uso: node src/cli.js crear-empresa "<Nombre>" <slug> <email> <contraseña-mín-10> ["Centro:centro" "Norte:norte" ...]');
  process.exit(1);
}
