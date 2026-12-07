import { describe, it, expect } from 'vitest';
import { horasDeInicio } from './horas-de-inicio';

/**
 * Caso real (Nudo Session, 2026-12-07): José atiende 9:00-18:00 (Bogotá,
 * UTC-5). «Barba y corte» dura 70 min y «Masaje Terapéutico» 30 min. Antes
 * ambos enseñaban la misma rejilla de 15 min.
 */
const H = (hhmm: string, dia = '2026-12-09') =>
  new Date(`${dia}T${hhmm}:00-05:00`).getTime();
const hora = (ms: number) =>
  new Date(ms - 5 * 3600_000).toISOString().slice(11, 16);
const franja = { inicio: H('09:00'), fin: H('18:00') };
const antes = H('00:00');

describe('horas de inicio según el servicio', () => {
  it('70 min: las horas van de 70 en 70 y la última termina antes del cierre', () => {
    const r = horasDeInicio({ franjas: [franja], duracionMin: 70, ocupadas: [], ahora: antes }).map(hora);
    expect(r).toEqual(['09:00', '10:10', '11:20', '12:30', '13:40', '14:50', '16:00']);
  });

  it('30 min: otro servicio enseña otras horas', () => {
    const r = horasDeInicio({ franjas: [franja], duracionMin: 30, ocupadas: [], ahora: antes }).map(hora);
    expect(r[0]).toBe('09:00');
    expect(r[1]).toBe('09:30');
    expect(r.at(-1)).toBe('17:30');
    expect(r).toHaveLength(18);
  });

  it('tras una cita tomada, la cadena sigue justo cuando termina', () => {
    // Masaje 9:30-10:00 → la barba de 9:00 ya no cabe; sigue a las 10:00.
    const r = horasDeInicio({
      franjas: [franja],
      duracionMin: 70,
      ocupadas: [{ inicio: H('09:30'), fin: H('10:00') }],
      ahora: antes,
    }).map(hora);
    expect(r.slice(0, 3)).toEqual(['10:00', '11:10', '12:20']);
    expect(r).not.toContain('09:00');
  });

  it('una cita que termina en minuto raro se redondea a 5', () => {
    const r = horasDeInicio({
      franjas: [franja],
      duracionMin: 30,
      ocupadas: [{ inicio: H('09:00'), fin: H('09:00') + 47 * 60_000 }],
      ahora: antes,
    }).map(hora);
    expect(r[0]).toBe('09:50');
  });

  it('hoy, con la franja empezada, arranca en el siguiente cuarto de hora', () => {
    const r = horasDeInicio({ franjas: [franja], duracionMin: 70, ocupadas: [], ahora: H('09:02') }).map(hora);
    expect(r[0]).toBe('09:15');
    expect(r[1]).toBe('10:25');
  });

  it('nunca ofrece una hora que se cruce con una cita', () => {
    const ocupadas = [
      { inicio: H('09:30'), fin: H('10:40') },
      { inicio: H('10:45'), fin: H('11:15') },
      { inicio: H('11:15'), fin: H('12:25') },
    ];
    const r = horasDeInicio({ franjas: [franja], duracionMin: 70, ocupadas, ahora: antes });
    for (const m of r) {
      expect(ocupadas.some((o) => m < o.fin && m + 70 * 60_000 > o.inicio)).toBe(false);
      expect(m + 70 * 60_000).toBeLessThanOrEqual(franja.fin);
    }
    expect(r.map(hora)[0]).toBe('12:25');
  });
});
