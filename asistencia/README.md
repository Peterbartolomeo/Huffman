# Asistencia — registro de entrada y salida

Sistema multiempresa para llevar el control de asistencia. Sin dependencias (solo Node.js ≥ 22.13).

## Cómo funciona
- **Kiosco / celular**: cada sucursal tiene su liga `https://tu-dominio/k/<empresa>/<sucursal>`; cada marcaje guarda en qué sucursal se hizo. El empleado escribe su código y PIN; el sistema alterna entrada/salida. Sirve igual en una tablet fija en la entrada o en el celular del empleado (opcional: guardar la ubicación).
- **Hora del servidor**: nunca se usa la hora del dispositivo.
- **Bitácora de solo inserción**: los registros no se editan ni se borran (triggers en la base). Las correcciones y anulaciones son renglones nuevos con motivo y autor.
- **Cadena de hashes**: cada registro incluye el hash del anterior; `Integridad` en el panel detecta cualquier alteración directa a la base de datos.
- **Sucursales**: los empleados son de la empresa y pueden marcar en cualquiera; el reporte muestra la sucursal (y `Centro → Norte` si entró en una y salió en otra) y se puede filtrar. Se agregan más desde el panel.
- **Horas extra y costo**: por empleado se captura salario diario, horas de jornada y descanso no pagado. El sistema calcula por semana (lunes a domingo) las horas extra, las separa en al doble (hasta el tope semanal) y al triple (el excedente), calcula el costo y avisa cuando alguien se acerca o rebasa los límites (horas por día, días por semana, tope semanal) o tiene marcajes incompletos. Los límites y multiplicadores son configurables por empresa porque las fuentes no coinciden (9 o 12 h semanales al doble; 3 o 4 h por día) y pueden cambiar con los lineamientos. La jornada semanal máxima baja por año (48 → 46 en 2027 → 44 → 42 → 40). Parámetros por defecto: 3 h/día, 3 días/semana, 9 h/semana al doble, triple después. **Verificar con abogado/contador.** El costo no incluye cuotas patronales ni el efecto en aguinaldo, vacaciones o PTU.
- **Excel automático**: `Panel → Horas extra → Descargar Excel` genera un .xlsx con 4 hojas (resumen a pagar por empleado, horas extra por semana con alertas, asistencia diaria y notas con los parámetros usados), con formato de moneda y totales con fórmulas.
- **Alta de empresas por su cuenta**: `/registro` crea la empresa, el administrador y una sucursal inicial. Para controlar quién se registra: `REGISTRO_CODIGO=xxxx` (exige código de invitación; enlace `/registro?codigo=xxxx`), `REGISTRO_CERRADO=1` (cierra el alta pública) y `REGISTRO_MAX_POR_HORA` (por defecto 5 altas por hora por red).
- **Checadores de huella/rostro por API**: cada equipo tiene su token y envía marcajes a `POST /api/dispositivos/eventos` (idempotente, tolera trabajar sin internet y avisa si el reloj del equipo está desfasado). Ver `API_DISPOSITIVOS.md`. Los registros del equipo entran a la misma bitácora inalterable.
- **Panel admin**: empleados (alta, cambio de PIN, desactivar — nunca se borran), registros, correcciones, reporte de horas por día y CSV para Excel.
- **Multiempresa**: todo está aislado por `empresa_id`; una instalación sirve a muchos clientes.

## Uso
```bash
cd asistencia
node src/cli.js crear-empresa "Mi Empresa" mi-empresa admin@miempresa.mx "una-clave-larga" "Centro:centro" "Norte:norte"
PORT=3000 node src/server.js        # en producción detrás de HTTPS (la cookie es Secure)
npm test
```
Variables: `TRUST_PROXY=1` (si va detrás de un proxy/HTTPS que manda `X-Forwarded-For`), `DB_FILE` (ruta de la base SQLite, por defecto `./asistencia.db`), `PORT`, `INSECURE_COOKIES=1` (solo para pruebas locales sin HTTPS).

## Antes del 1 de enero
1. Despliega en un servidor con HTTPS (un VPS pequeño o Fly.io/Railway con volumen persistente). **Haz respaldo diario** del archivo `.db`.
2. Crea la empresa y da de alta a los empleados con su código y PIN.
3. Prueba una semana en paralelo con el método actual.
4. Revisa con tu contador o abogado laboral que los campos y la conservación cumplan la normativa aplicable (la LFT, art. 804, exige conservar los controles de asistencia mientras dure la relación laboral y un año más; confirma el plazo vigente de la reforma).
5. Aviso de privacidad: los empleados deben conocerlo (LFPDPPP). No se guardan datos biométricos.

## Para revender / escalar
- Cambiar SQLite por PostgreSQL (Supabase) cuando haya muchas empresas: el esquema ya incluye `empresa_id` en todo; solo cambia `db.js` y las consultas.
- Pendiente (no incluido): cobro/suscripción a tus clientes, verificación de correo y recuperación de contraseña por correo, varios admins por empresa, adaptadores de modelos concretos de checador (ZKTeco, Hikvision...: deben probarse con el equipo real), términos y aviso de privacidad, WebAuthn (huella/Face ID del celular), firma/constancia mensual en PDF.
- Las bases de datos creadas antes de la versión con checadores deben recrearse (cambió una restricción de la tabla `registros`).
