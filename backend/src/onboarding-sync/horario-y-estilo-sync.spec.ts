import { describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';
import {
  OnboardingSyncService,
  datosDeTarjetaDeSellos,
  filasDeHorario,
} from './onboarding-sync.service';

/**
 * Dos huecos que encontró el equipo del Onboarding (2026-12-05):
 *  - el estilo de franja llegaba y la lista blanca lo tiraba;
 *  - un tramo de horario malo tumbaba el PUT entero y dejaba al negocio sin
 *    horario (13 de 63, casi todos bares que cierran pasada la medianoche).
 */
describe('datosDeTarjetaDeSellos · stripStyle', () => {
  it('guarda el estilo elegido', () => {
    expect(datosDeTarjetaDeSellos({ stripStyle: { estilo: 'TAZA' } }).stripStyle).toEqual({
      estilo: 'TAZA',
    });
  });

  it('null vuelve al clásico (DbNull, no null)', () => {
    expect(datosDeTarjetaDeSellos({ stripStyle: null }).stripStyle).toBe(Prisma.DbNull);
  });

  it('ausente no toca el estilo que ya tenía', () => {
    expect('stripStyle' in datosDeTarjetaDeSellos({ name: 'Café' })).toBe(false);
  });

  it('un estilo inválido se ignora sin tumbar el resto de la tarjeta', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const d = datosDeTarjetaDeSellos({ name: 'Café', stripStyle: { estilo: 'NO_EXISTE' } });
    expect('stripStyle' in d).toBe(false);
    expect(d.name).toBe('Café');
    warn.mockRestore();
  });
});

describe('filasDeHorario', () => {
  it('guarda las filas válidas y devuelve cuáles fallaron', () => {
    const r = filasDeHorario([
      { weekday: 1, startMin: 480, endMin: 1020 },
      { weekday: 9, startMin: 480, endMin: 1020 },
      { weekday: 2, startMin: 'abc', endMin: 1020 },
      { weekday: 3, startMin: 600, endMin: 600 },
    ]);
    expect(r.filas).toEqual([{ weekday: 1, startMin: 480, endMin: 1020 }]);
    expect(r.rechazados.map((x) => x.item)).toEqual([1, 2, 3]);
  });

  it('parte en dos el tramo que cruza medianoche', () => {
    // Viernes 22:00 → 02:00.
    const r = filasDeHorario([{ weekday: 5, startMin: 1320, endMin: 120 }]);
    expect(r.filas).toEqual([
      { weekday: 5, startMin: 1320, endMin: 1440 },
      { weekday: 6, startMin: 0, endMin: 120 },
    ]);
    expect(r.partidos).toBe(1);
    expect(r.rechazados).toEqual([]);
  });

  it('el sábado que cruza medianoche sigue en domingo', () => {
    const r = filasDeHorario([{ weekday: 6, startMin: 1260, endMin: 180 }]);
    expect(r.filas[1]).toEqual({ weekday: 0, startMin: 0, endMin: 180 });
  });

  it('endMin 0 es «hasta medianoche», no un tramo partido', () => {
    const r = filasDeHorario([{ weekday: 4, startMin: 1080, endMin: 0 }]);
    expect(r.filas).toEqual([{ weekday: 4, startMin: 1080, endMin: 1440 }]);
    expect(r.partidos).toBe(0);
  });

  it('si ya venía partido no se duplica', () => {
    const r = filasDeHorario([
      { weekday: 5, startMin: 1320, endMin: 120 },
      { weekday: 6, startMin: 0, endMin: 120 },
    ]);
    expect(r.filas).toHaveLength(2);
  });
});

describe('syncHours', () => {
  function servicio() {
    const prisma: any = {
      serviceAvailability: {
        deleteMany: vi.fn(() => 'del'),
        createMany: vi.fn(() => 'crear'),
      },
      $transaction: vi.fn(async () => []),
    };
    const svc = new (OnboardingSyncService as any)(prisma, {}, {}, {});
    return { svc: svc as OnboardingSyncService, prisma };
  }

  it('con un tramo malo guarda los buenos', async () => {
    const { svc, prisma } = servicio();
    const r: any = await svc.syncHours('t1', [
      { weekday: 1, startMin: 480, endMin: 1020 },
      { weekday: 8, startMin: 480, endMin: 1020 },
    ]);
    expect(r.ok).toBe(true);
    expect(r.count).toBe(1);
    expect(r.rechazados).toHaveLength(1);
    expect(prisma.serviceAvailability.createMany).toHaveBeenCalledWith({
      data: [{ tenantId: 't1', weekday: 1, startMin: 480, endMin: 1020 }],
    });
  });

  it('si nada sirve NO borra el horario que ya tenía', async () => {
    const { svc, prisma } = servicio();
    const r: any = await svc.syncHours('t1', [{ weekday: 8, startMin: 1, endMin: 2 }]);
    expect(r.ok).toBe(false);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.serviceAvailability.deleteMany).not.toHaveBeenCalled();
  });

  it('el arreglo vacío sigue significando «sin horario»', async () => {
    const { svc, prisma } = servicio();
    const r: any = await svc.syncHours('t1', []);
    expect(r.ok).toBe(true);
    expect(prisma.$transaction).toHaveBeenCalled();
  });
});
