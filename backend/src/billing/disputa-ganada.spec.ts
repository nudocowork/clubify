import { describe, expect, it, vi } from 'vitest';
import { cerrarDisputaAFavor, transaccionesConDisputaGanada } from './disputa-ganada';

const d = (iso: string) => new Date(iso);

describe('transaccionesConDisputaGanada', () => {
  it('cobro confirmado después de la disputa = ganada', () => {
    const r = transaccionesConDisputaGanada([
      { eventType: 'PURCHASE_APPROVED', processedAt: d('2026-12-18T13:52:00Z'), tx: 'A' },
      { eventType: 'PURCHASE_PROTEST', processedAt: d('2026-12-23T17:19:00Z'), tx: 'A' },
      { eventType: 'PURCHASE_COMPLETE', processedAt: d('2026-12-28T10:00:00Z'), tx: 'A' },
    ]);
    expect([...r]).toEqual(['A']);
  });

  it('el patrón real de producción (disputa → reembolso) NO es ganada', () => {
    const r = transaccionesConDisputaGanada([
      { eventType: 'PURCHASE_APPROVED', processedAt: d('2026-10-23T13:30:00Z'), tx: 'B' },
      { eventType: 'PURCHASE_COMPLETE', processedAt: d('2026-10-31T08:18:00Z'), tx: 'B' },
      { eventType: 'PURCHASE_PROTEST', processedAt: d('2026-11-23T14:59:00Z'), tx: 'B' },
      { eventType: 'PURCHASE_REFUNDED', processedAt: d('2026-11-24T03:41:00Z'), tx: 'B' },
    ]);
    expect(r.size).toBe(0);
  });

  it('un COMPLETE anterior a la disputa no la cierra', () => {
    const r = transaccionesConDisputaGanada([
      { eventType: 'PURCHASE_COMPLETE', processedAt: d('2026-10-31T08:18:00Z'), tx: 'C' },
      { eventType: 'PURCHASE_PROTEST', processedAt: d('2026-11-23T14:59:00Z'), tx: 'C' },
    ]);
    expect(r.size).toBe(0);
  });

  it('confirmado y luego reembolsado igual: no es ganada', () => {
    const r = transaccionesConDisputaGanada([
      { eventType: 'PURCHASE_PROTEST', processedAt: d('2026-12-23T00:00:00Z'), tx: 'D' },
      { eventType: 'PURCHASE_COMPLETE', processedAt: d('2026-12-24T00:00:00Z'), tx: 'D' },
      { eventType: 'PURCHASE_CHARGEBACK', processedAt: d('2027-01-10T00:00:00Z'), tx: 'D' },
    ]);
    expect(r.size).toBe(0);
  });
});

function prismaCon(count: number) {
  const updateMany = vi.fn().mockResolvedValue({ count });
  return { prisma: { incomeRecord: { updateMany } }, updateMany };
}

describe('cerrarDisputaAFavor', () => {
  it('devuelve a PAGADO solo el ingreso EN_DISPUTA de esa transacción', async () => {
    const { prisma, updateMany } = prismaCon(1);
    await expect(cerrarDisputaAFavor(prisma, 'HP2722143763', false)).resolves.toBe(true);
    expect(updateMany).toHaveBeenCalledWith({
      where: { gateway: 'HOTMART', externalTxId: 'HP2722143763', status: 'EN_DISPUTA' },
      data: { status: 'PAGADO', refundedAt: null },
    });
  });

  it('un cobro que no estaba en disputa (o ya reembolsado) no cambia nada', async () => {
    const { prisma } = prismaCon(0);
    await expect(cerrarDisputaAFavor(prisma, 'HP1', false)).resolves.toBe(false);
  });

  it('sin transacción o en prueba gratis no consulta', async () => {
    const { prisma, updateMany } = prismaCon(1);
    await expect(cerrarDisputaAFavor(prisma, null, false)).resolves.toBe(false);
    await expect(cerrarDisputaAFavor(prisma, 'HP1', true)).resolves.toBe(false);
    expect(updateMany).not.toHaveBeenCalled();
  });
});
