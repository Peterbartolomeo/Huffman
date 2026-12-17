import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calcularSemana, maxSemanalLegal } from '../src/extras.js';

const dia = (fecha, horas, extra = {}) => ({ fecha, minutos: horas * 60, incompleto: false, ...extra });
const emp = { salario_diario: 400, horas_jornada: 8, horas_semana: 48, descanso_min: 0 };

test('semana normal: sin horas extra', () => {
  const r = calcularSemana(['02', '03', '04', '05', '06'].map((d) => dia(`2026-11-${d}`, 8)), emp);
  assert.equal(r.horas_extra, 0); assert.equal(r.costo_extra, 0); assert.deepEqual(r.alertas, []);
});

test('una hora extra se paga al doble: Juan Pérez se queda una hora', () => {
  const r = calcularSemana([dia('2026-11-02', 9), dia('2026-11-03', 8)], emp);
  assert.equal(r.horas_extra, 1); assert.equal(r.horas_dobles, 1); assert.equal(r.horas_triples, 0);
  assert.equal(r.tarifa_hora, 50);
  assert.equal(r.costo_extra, 100);          // 1 h × $50 × 2
});

test('más de 9 h extra semanales: el excedente se paga al triple', () => {
  const r = calcularSemana(['02', '03', '04', '05', '06'].map((d) => dia(`2026-11-${d}`, 10)), emp); // 2 h extra × 5 días = 10 h
  assert.equal(r.horas_extra, 10); assert.equal(r.horas_dobles, 9); assert.equal(r.horas_triples, 1);
  assert.equal(r.costo_extra, 9 * 50 * 2 + 1 * 50 * 3);   // 1050
  assert.ok(r.alertas.some((a) => /triple/.test(a)));
  assert.ok(r.alertas.some((a) => /5 días/.test(a)), 'más de 3 días con extra');
});

test('alerta si un día pasa de 3 h extra', () => {
  const r = calcularSemana([dia('2026-11-02', 12)], emp);
  assert.equal(r.horas_extra, 4);
  assert.ok(r.alertas.some((a) => /Más de 3 h extra/.test(a)));
});

test('alerta preventiva cerca del límite de 9 h', () => {
  const r = calcularSemana([dia('2026-11-02', 11), dia('2026-11-03', 11), dia('2026-11-04', 10)], emp); // 3+3+2 = 8 h
  assert.equal(r.restante_dobles, 1);
  assert.ok(r.alertas.some((a) => /Cerca del límite/.test(a)));
});

test('exceso sobre el máximo semanal cuenta aunque ningún día pase de la jornada', () => {
  // 6 días × 8 h = 48 h; con máximo de 46 h (2027) son 2 h extra.
  const r = calcularSemana(['04', '05', '06', '07', '08', '09'].map((d) => dia(`2027-01-${d}`, 8)), { ...emp, horas_semana: null });
  assert.equal(maxSemanalLegal('2027-01-04'), 46);
  assert.equal(r.horas_extra, 2);
});

test('el descanso no pagado se descuenta de cada día', () => {
  const r = calcularSemana([dia('2026-11-02', 9)], { ...emp, descanso_min: 60 });
  assert.equal(r.horas_trabajadas, 8); assert.equal(r.horas_extra, 0);
});

test('sin salario no se inventa un costo y se avisa', () => {
  const r = calcularSemana([dia('2026-11-02', 10)], { ...emp, salario_diario: null });
  assert.equal(r.costo_extra, null); assert.ok(r.alertas.some((a) => /salario/.test(a)));
});

test('marcajes incompletos generan alerta', () => {
  const r = calcularSemana([dia('2026-11-02', 4, { incompleto: true })], emp);
  assert.ok(r.alertas.some((a) => /incompletos/.test(a)));
});

test('los límites son configurables', () => {
  const cfg = { extra_tope_diario: 4, extra_dias_semana: 4, extra_tope_semanal: 12, mult_doble: 2, mult_triple: 3 };
  const r = calcularSemana(['02', '03', '04', '05', '06'].map((d) => dia(`2026-11-${d}`, 10)), emp, cfg);
  assert.equal(r.horas_dobles, 10); assert.equal(r.horas_triples, 0);
});
