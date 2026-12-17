// Cálculo de horas extra. Todos los parámetros legales son configurables por empresa
// porque pueden cambiar con los lineamientos de la reforma (verificar contra el DOF).

export const CONFIG_EXTRA = {
  extra_tope_diario: 3,     // máx. horas extra por día (LFT art. 66)
  extra_dias_semana: 3,     // máx. días con horas extra por semana (art. 66)
  extra_tope_semanal: 9,    // hasta aquí se pagan al doble; lo que excede, al triple (arts. 67 y 68)
  mult_doble: 2,
  mult_triple: 3,
};

// Jornada semanal máxima legal por año según la reducción gradual (48 → 40 horas).
export function maxSemanalLegal(fechaISO) {
  const y = +fechaISO.slice(0, 4);
  return y <= 2026 ? 48 : y === 2027 ? 46 : y === 2028 ? 44 : y === 2029 ? 42 : 40;
}

const r2 = (n) => Math.round(n * 100) / 100;

/**
 * dias: [{ fecha:'YYYY-MM-DD', minutos, incompleto }] de UNA semana de UN empleado.
 * emp: { salario_diario, horas_jornada, horas_semana|null, descanso_min }
 */
export function calcularSemana(dias, emp, cfg = CONFIG_EXTRA) {
  const descanso = emp.descanso_min || 0;
  const horasPorDia = dias.map((d) => ({
    fecha: d.fecha,
    h: Math.max(0, d.minutos - (d.minutos >= 240 ? descanso : 0)) / 60,
  }));
  const total = horasPorDia.reduce((a, d) => a + d.h, 0);
  const jornada = emp.horas_jornada || 8;
  const maxSemana = emp.horas_semana ?? maxSemanalLegal(dias[0].fecha);

  const extraDia = horasPorDia.map((d) => ({ fecha: d.fecha, h: Math.max(0, d.h - jornada) }));
  const sumaDiaria = extraDia.reduce((a, d) => a + d.h, 0);
  // Se toma el mayor entre el exceso diario y el exceso sobre el máximo semanal (sin duplicar).
  const extra = Math.max(sumaDiaria, Math.max(0, total - maxSemana));

  const dobles = Math.min(extra, cfg.extra_tope_semanal);
  const triples = Math.max(0, extra - cfg.extra_tope_semanal);
  const tarifa = emp.salario_diario ? emp.salario_diario / jornada : null;
  const costo = tarifa == null ? null : tarifa * (dobles * cfg.mult_doble + triples * cfg.mult_triple);

  const alertas = [];
  if (tarifa == null) alertas.push('Falta el salario diario: no se puede calcular el costo');
  if (dias.some((d) => d.incompleto)) alertas.push('Hay marcajes incompletos: las horas pueden estar subestimadas');
  const largos = extraDia.filter((d) => d.h > cfg.extra_tope_diario + 1e-9);
  if (largos.length) alertas.push(`Más de ${cfg.extra_tope_diario} h extra en un día: ${largos.map((d) => `${d.fecha} (${r2(d.h)} h)`).join(', ')}`);
  const diasConExtra = extraDia.filter((d) => d.h > 1e-9).length;
  if (diasConExtra > cfg.extra_dias_semana) alertas.push(`Horas extra en ${diasConExtra} días (límite ${cfg.extra_dias_semana} por semana)`);
  if (triples > 1e-9) alertas.push(`Excede ${cfg.extra_tope_semanal} h extra semanales: ${r2(triples)} h se pagan al triple`);
  else if (cfg.extra_tope_semanal - dobles <= 2 && dobles > 0) alertas.push(`Cerca del límite semanal: quedan ${r2(cfg.extra_tope_semanal - dobles)} h al doble`);

  return {
    horas_trabajadas: r2(total),
    horas_extra: r2(extra),
    horas_dobles: r2(dobles),
    horas_triples: r2(triples),
    restante_dobles: r2(Math.max(0, cfg.extra_tope_semanal - dobles)),
    tarifa_hora: tarifa == null ? null : r2(tarifa),
    costo_extra: costo == null ? null : r2(costo),
    alertas,
  };
}
