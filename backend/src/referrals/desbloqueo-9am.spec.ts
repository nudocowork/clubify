/**
 * Las comisiones que cumplen su retención se habilitan a las 9:00 de Bogotá,
 * todas las del día de una vez.
 *
 * NO necesita base de datos ni red.
 *
 * Qué pasó (corte del 15-dic-2026): el desbloqueo corría a las 22:00 de Bogotá
 * y soltaba solo lo que tenía `availableAt <= ahora`. Cuatro comisiones con
 * `availableAt` el 15 entre las 8:40 y las 12:20 entraban al corte recién de
 * noche; de día la contadora veía el corte corto y podía pagar de menos. Sara
 * decidió (2026-12-12): «a las 9 am, todos los días, sin importar si es 15».
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { ReferralsService } from './referrals.service';

afterEach(() => {
  vi.useRealTimers();
});

type Fila = {
  id: string;
  status: 'PENDING' | 'APPROVED';
  availableAt: Date | null;
  createdAt: Date;
};

/** Evalúa en memoria el `where` del `updateMany` de la promoción. */
function coincide(f: Fila, where: any): boolean {
  if (where.status && f.status !== where.status) return false;
  return where.OR.some((o: any) => {
    if (o.availableAt === null) {
      return f.availableAt === null && f.createdAt < o.createdAt.lt;
    }
    if (o.availableAt?.lt) return !!f.availableAt && f.availableAt < o.availableAt.lt;
    if (o.availableAt?.lte) return !!f.availableAt && f.availableAt <= o.availableAt.lte;
    throw new Error(`rama no contemplada: ${JSON.stringify(o)}`);
  });
}

/** Corre la promoción en el instante `ahora` y devuelve los ids promovidos. */
async function promoverA(ahoraUtc: string, filas: Fila[]): Promise<string[]> {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(ahoraUtc));
  const svc = Object.create(ReferralsService.prototype) as any;
  svc.logger = { log: vi.fn(), warn: vi.fn(), error: vi.fn() };
  let promovidas: string[] = [];
  svc.prisma = {
    commission: {
      updateMany: vi.fn(async ({ where }: any) => {
        promovidas = filas.filter((f) => coincide(f, where)).map((f) => f.id);
        return { count: promovidas.length };
      }),
    },
  };
  await svc.promotePendingToApproved();
  return promovidas;
}

const pendiente = (id: string, availableAtUtc: string | null, createdAtUtc = '2026-11-01T12:00:00Z'): Fila => ({
  id,
  status: 'PENDING',
  availableAt: availableAtUtc ? new Date(availableAtUtc) : null,
  createdAt: new Date(createdAtUtc),
});

// Bogotá = UTC-5 sin horario de verano.
const HOY_14H = pendiente('hoy-14h', '2026-12-15T19:00:00Z'); // 15-dic 14:00 Bogotá
const HOY_8H40 = pendiente('hoy-8h40', '2026-12-15T13:40:00Z'); // 15-dic 08:40 Bogotá
const MANANA_00H = pendiente('manana-00h', '2026-12-16T05:00:00Z'); // 16-dic 00:00 Bogotá
const MANANA_9H = pendiente('manana-9h', '2026-12-16T14:00:00Z'); // 16-dic 09:00 Bogotá
const AYER_23H = pendiente('ayer-23h', '2026-12-15T04:00:00Z'); // 14-dic 23:00 Bogotá

describe('a las 9:00 de Bogotá se habilita todo lo que vence HOY', () => {
  const NUEVE_AM = '2026-12-15T14:00:00Z'; // 15-dic 09:00 Bogotá

  it('una que vence hoy a las 14:00 se promueve en el disparo de las 9:00', async () => {
    expect(await promoverA(NUEVE_AM, [HOY_14H])).toEqual(['hoy-14h']);
  });

  it('una que vence mañana NO se promueve', async () => {
    expect(await promoverA(NUEVE_AM, [MANANA_9H, MANANA_00H])).toEqual([]);
  });

  it('lo vencido en días anteriores también entra', async () => {
    expect(await promoverA(NUEVE_AM, [AYER_23H, HOY_8H40])).toEqual(['ayer-23h', 'hoy-8h40']);
  });

  it('legacy sin availableAt: createdAt + 15 días con la misma regla', async () => {
    const venceHoy = pendiente('legacy-hoy', null, '2026-11-30T19:00:00Z'); // +15d = 15-dic 14:00
    const venceManana = pendiente('legacy-manana', null, '2026-12-01T14:00:00Z'); // +15d = 16-dic 09:00
    expect(await promoverA(NUEVE_AM, [venceHoy, venceManana])).toEqual(['legacy-hoy']);
  });

  it('solo mira PENDING: el filtro de estado sigue en la consulta', async () => {
    const aprobada: Fila = { ...HOY_14H, id: 'ya-aprobada', status: 'APPROVED' };
    expect(await promoverA(NUEVE_AM, [aprobada])).toEqual([]);
  });
});

describe('ningún disparo adelanta plata del día antes de las 9', () => {
  it('a las 8:59 no suelta ni lo que ya venció hoy a las 8:40', async () => {
    const OCHO_59 = '2026-12-15T13:59:00Z';
    expect(await promoverA(OCHO_59, [HOY_8H40, HOY_14H, AYER_23H])).toEqual(['ayer-23h']);
  });

  it('el tick de medianoche no suelta nada del día que empieza', async () => {
    const MEDIANOCHE = '2026-12-16T05:00:00Z'; // 16-dic 00:00 Bogotá
    expect(await promoverA(MEDIANOCHE, [MANANA_00H, MANANA_9H, HOY_14H])).toEqual(['hoy-14h']);
  });

  it('el cron de las 3 AM UTC (22:00 Bogotá) suelta lo mismo que el de las 9', async () => {
    const TRES_AM_UTC = '2026-12-16T03:00:00Z'; // 15-dic 22:00 Bogotá
    expect(await promoverA(TRES_AM_UTC, [HOY_14H, HOY_8H40, MANANA_00H])).toEqual([
      'hoy-14h',
      'hoy-8h40',
    ]);
  });
});
