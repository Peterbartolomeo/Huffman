# API para conectar checadores (huella, rostro, tarjeta)

Cualquier equipo o programa que pueda hacer una petición HTTPS puede enviar marcajes. Los marcajes entran a la misma
bitácora inalterable y cuentan para el reporte, las horas extra y el Excel.

## 1. Dar de alta el checador
Panel → **Checadores** → *Agregar checador* (nombre, sucursal, tipo). Se muestra un **token** (`ck_...`) **una sola vez**.
Si se pierde, se genera uno nuevo con *Nuevo token* (el anterior deja de funcionar).

## 2. Vincular empleados
Registra a cada empleado en el checador **con el mismo código** que tiene en el sistema, y el marcaje se vincula solo.
Si el equipo usa otro ID, indícalo en Panel → Empleados → *ID checador*.
(Las plantillas de huella/rostro se quedan en el equipo; este sistema solo recibe el ID del empleado.)

## 3. Probar la conexión
```bash
curl -H "Authorization: Bearer ck_TU_TOKEN" https://TU-DOMINIO/api/dispositivos/ping
# {"ok":true,"dispositivo":"Huella entrada Centro","hora_servidor":"2027-01-04T14:00:00.000Z"}
```

## 4. Enviar marcajes
`POST /api/dispositivos/eventos` con `Authorization: Bearer ck_TU_TOKEN` y `Content-Type: application/json`.

```json
{
  "hora_dispositivo": "2027-01-04T08:05:10-06:00",
  "eventos": [
    { "id_empleado": "101", "ts": "2027-01-04T08:01:12-06:00", "evento_id": "8841" },
    { "id_empleado": "101", "ts": "2027-01-04T17:32:40-06:00", "evento_id": "8902", "tipo": "salida" }
  ]
}
```

| Campo | Obligatorio | Descripción |
|---|---|---|
| `eventos` | sí | Hasta 500 por envío. |
| `id_empleado` | sí | ID del empleado en el equipo (su código, o su *ID checador*). |
| `ts` | sí | Hora del marcaje en ISO-8601 **con zona** (`-06:00` o `Z`). No se aceptan futuros ni de hace más de 1 año. |
| `evento_id` | recomendado | ID único del evento en el equipo. Con él, reenviar un evento **no lo duplica**. Sin él se usa empleado + hora. |
| `tipo` | no | `entrada`, `salida` o `auto` (por defecto): `auto` alterna entrada/salida. Si el equipo ya distingue entrada y salida, mándalo. |
| `hora_dispositivo` | recomendado | Hora actual del equipo; el panel avisa si está desfasado más de 2 minutos. |

Respuesta (`200`): un resultado por evento, en el mismo orden.
```json
{ "recibidos": 2, "registrados": 2, "hora_servidor": "...", "deriva_seg": 3,
  "resultados": [ { "estado": "registrado", "id": 57, "empleado": "Ana López", "tipo": "entrada", "evento_id": "8841" }, ... ] }
```
Estados: `registrado`, `duplicado` (ya existía; es correcto reintentar), `ignorado` (rebote: menos de 60 s del marcaje
anterior con `tipo: auto`) y `error` (con el motivo: empleado no encontrado, hora inválida...). Un error en un evento no impide
registrar los demás.

Códigos HTTP: `401` token inválido o equipo desactivado (tras 5 intentos fallidos desde una IP, `429` unos minutos), `400/413` envío inválido.

## Recomendaciones para quien integra el equipo
- Mantén el reloj del equipo sincronizado (NTP). Los marcajes usan **la hora del equipo**; el sistema guarda además cuándo los recibió.
- Si el equipo se queda sin internet, guarda los eventos y reenvíalos después con su `evento_id`: se registran con su hora original, sin duplicarse.
- Envía los eventos en orden cronológico y usa siempre HTTPS.
- Muchos equipos (p. ej. ZKTeco) hablan protocolos propios (SDK/“push”) y no hacen peticiones JSON directamente: se necesita un
  **adaptador** pequeño (un script en una mini PC de la sucursal, o un servicio) que lea el equipo y llame a esta API. Debe probarse con el
  modelo concreto antes de venderlo.
