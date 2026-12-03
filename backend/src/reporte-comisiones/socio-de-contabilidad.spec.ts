import { describe, it, expect, vi } from 'vitest';
import { Prisma } from '@prisma/client';
import { ReporteComisionesService } from './reporte-comisiones.service';
import { baseDelRango, socioDeContabilidad } from './socio-de-contabilidad';

/**
 * La parte del socio de Contabilidad se ENSEÑA en «Socios comerciales», pero
 * no se suma a nada: ya se le paga desde Contabilidad (bitácora 136). Si un
 * día entrara en el total, el cierre o el pendiente, se le pagaría dos veces.
 */

describe('base del socio según el rango', () => {
  it('hasta septiembre de 2026 es el bruto; desde octubre, el neto; cruzando, mixta', () => {
    expect(baseDelRango('2026-09-01', '2026-09-30', '2026-10-17')).toBe('BRUTO');
    expect(baseDelRango('2026-10-01', '2026-10-31', '2026-10-17')).toBe('NETO');
    expect(baseDelRango('2026-09-15', '2026-10-15', '2026-10-17')).toBe('MIXTA');
    // Sin «desde» empieza en el pasado; sin «hasta», llega a hoy.
    expect(baseDelRango(undefined, undefined, '2026-10-17')).toBe('MIXTA');
    expect(baseDelRango('2026-10-05', undefined, '2026-10-17')).toBe('NETO');
  });

  it('aplica el % sobre la base que llega de Contabilidad', () => {
    const s = socioDeContabilidad({ baseUsd: 1234.5, porcentaje: 10, desde: '2026-10-01', hasta: '2026-10-31', hoy: '2026-10-17' });
    expect(s.montoUsd).toBe(123.45);
    expect(s.nombre).toBe('Socio (Javier)');
    expect(s.nota).toContain('no es una comisión del corte');
    expect(s.informativo).toBe(true);
  });
});

function servicio(baseDelSocioUsd: number) {
  const comision = {
    id: 'c1',
    status: 'APPROVED',
    paymentStatus: 'PENDING',
    amount: new Prisma.Decimal(40),
    amountPaid: new Prisma.Decimal(0),
    payoutBatchId: null,
    recipientCodeId: 'soc',
    recipientCode: { id: 'soc', ownerName: 'Socio viejo', role: 'SOCIO' },
    referralUse: null,
    businessGroup: null,
    payoutBatch: null,
    periodKey: '2026-10',
    businessDate: new Date('2026-10-05T15:00:00Z'),
    createdAt: new Date('2026-10-05T15:00:00Z'),
    baseAmountUsd: null,
    appliedPercent: null,
    notes: null,
  };
  const prisma: any = {
    whiteLabel: { findFirst: async () => ({ id: 'wl-clubify' }) },
    setting: { findMany: async () => [], findUnique: async () => null },
    commission: { findMany: async () => [comision] },
    salesTeamMember: { findMany: async () => [] },
    referralCode: { findMany: async () => [] },
    incomeRecord: { aggregate: async () => ({ _sum: { grossUsd: new Prisma.Decimal(5000) }, _count: { _all: 3 } }) },
  };
  const income = { summary: vi.fn(async () => ({ baseDelSocioUsd })) };
  return { svc: new ReporteComisionesService(prisma, {} as any, {} as any, income as any), income };
}

/**
 * Javier (2026-12-03): el monto del socio NO es una comisión, es su % de
 * sociedad, y se calcula SOLO en Contabilidad. Por eso el reporte de comisiones
 * ya no lo muestra (ni como línea informativa, ni como comisión del corte) y
 * pide a la base que excluya el rol SOCIO.
 */
describe('el socio ya no aparece en el reporte de comisiones', () => {
  const f = { desde: '2026-10-01', hasta: '2026-10-31' };

  it('no sale la línea informativa del socio', async () => {
    const r = await servicio(2000).svc.resumen(f);
    expect(r.socioContabilidad).toBeNull();
  });

  it('el reporte pide excluir el rol SOCIO en el where de comisiones', async () => {
    const { svc } = servicio(2000);
    let whereUsado: any = null;
    (svc as any).prisma.commission.findMany = async ({ where }: any) => {
      whereUsado = where;
      return [];
    };
    await svc.resumen(f);
    // El where lleva la exclusión del socio (NO_ES_COMISION_DEL_SOCIO).
    expect(JSON.stringify(whereUsado)).toContain('SOCIO');
    // Sin comisiones, el total es 0.
    const r2 = await (async () => {
      (svc as any).prisma.commission.findMany = async () => [];
      return svc.resumen(f);
    })();
    expect(r2.general.comisionesUsd).toBe(0);
  });
});
