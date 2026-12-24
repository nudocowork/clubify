import { describe, expect, it } from 'vitest';
import {
  colaboradorDelRegistro,
  nuevoCodigoDeColaborador,
  ordenarRanking,
  rangoDelMes,
} from './colaboradores';

const prismaCon = (c: { id: string; tenantId: string; activo: boolean } | null) => ({
  colaborador: { findUnique: async () => c },
});

describe('a quién se le atribuye un registro', () => {
  it('código de este negocio y activo → ese colaborador', async () => {
    expect(await colaboradorDelRegistro(prismaCon({ id: 'c1', tenantId: 't', activo: true }), 'ab12', 't')).toBe('c1');
  });
  it('código de OTRO negocio no suma en este ranking', async () => {
    expect(await colaboradorDelRegistro(prismaCon({ id: 'c1', tenantId: 'otro', activo: true }), 'AB12', 't')).toBeNull();
  });
  it('colaborador dado de baja ya no atribuye', async () => {
    expect(await colaboradorDelRegistro(prismaCon({ id: 'c1', tenantId: 't', activo: false }), 'AB12', 't')).toBeNull();
  });
  it('sin código, inexistente o con la base caída: no atribuye y no revienta', async () => {
    expect(await colaboradorDelRegistro(prismaCon(null), undefined, 't')).toBeNull();
    expect(await colaboradorDelRegistro(prismaCon(null), 'NOEXISTE', 't')).toBeNull();
    const rota = { colaborador: { findUnique: async () => { throw new Error('db'); } } };
    expect(await colaboradorDelRegistro(rota, 'AB12', 't')).toBeNull();
  });
});

describe('el mes del ranking va en la hora del negocio', () => {
  it('diciembre en Bogotá empieza a las 05:00 UTC del día 1', () => {
    const r = rangoDelMes('2026-12', 'America/Bogota');
    expect(r.desde.toISOString()).toBe('2026-12-01T05:00:00.000Z');
    expect(r.hasta.toISOString()).toBe('2027-01-01T05:00:00.000Z');
  });
  it('un registro del 30 nov a las 8 p. m. en Bogotá es de noviembre, no de diciembre', () => {
    const registro = new Date('2026-12-01T01:00:00Z'); // 30 nov 20:00 en Bogotá
    const nov = rangoDelMes('2026-11', 'America/Bogota');
    expect(registro >= nov.desde && registro < nov.hasta).toBe(true);
  });
  it('sin mes, el mes en curso en la zona del negocio', () => {
    const r = rangoDelMes(undefined, 'America/Bogota', new Date('2027-01-01T03:00:00Z')); // 31 dic 22:00
    expect(r.mes).toBe('2026-12');
  });
  it('zona inválida cae a Bogotá', () => {
    expect(rangoDelMes('2026-12', 'No/Existe').desde.toISOString()).toBe('2026-12-01T05:00:00.000Z');
  });
  it('España con horario de verano', () => {
    expect(rangoDelMes('2026-07', 'Europe/Madrid').desde.toISOString()).toBe('2026-06-30T22:00:00.000Z');
  });
});

describe('ranking', () => {
  it('manda quien más clientes logró que AGREGARAN la tarjeta, no quien más llenó formularios', () => {
    const r = ordenarRanking([
      { id: 'a', nombre: 'Ana', codigo: 'A', activo: true, registros: 30, conTarjeta: 5 },
      { id: 'b', nombre: 'Beto', codigo: 'B', activo: true, registros: 12, conTarjeta: 11 },
    ]);
    expect(r.map((f) => f.id)).toEqual(['b', 'a']);
  });
});

it('el código no trae caracteres que se confunden (0/O, 1/I/L)', () => {
  for (let i = 0; i < 200; i++) expect(nuevoCodigoDeColaborador()).toMatch(/^[2-9A-HJKMNP-Z]{8}$/);
});
