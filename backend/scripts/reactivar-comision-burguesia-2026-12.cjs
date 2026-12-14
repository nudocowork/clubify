/* eslint-disable */
/**
 * La burguesía: reactiva la comisión del cobro HP4277799058 (3,40 USD,
 * Nicolas ¡TeamClosers!).
 *
 * El 12-dic se anuló porque el plan era reembolsar los dos cobros de Hotmart
 * del 5-dic. Solo se pudo devolver HP1459528689: el de HP4277799058 cerró su
 * garantía el 13-dic y el dinero quedó recibido (sigue PAGADO en
 * Contabilidad). El 14-dic Sara decidió reactivarla para el corte del 30-dic.
 *
 * Vuelve a PENDING con su `availableAt` de siempre (20-dic): el desbloqueo
 * diario la pasa a APPROVED ese día y el cierre del 30 la incluye. No se toca
 * `availableAt` ni el monto, y solo se escribe si sigue REJECTED y sin corte.
 *
 * Uso: railway run --service backend --environment production node scripts/reactivar-comision-burguesia-2026-12.cjs [--aplicar]
 */
const { PrismaClient } = require('@prisma/client');

const ID = 'd13b81af-5e16-4a5b-910f-0613fb24b587';
const TX = 'HP4277799058';
const APLICAR = process.argv.includes('--aplicar');

(async () => {
  const prisma = new PrismaClient({
    datasources: { db: { url: process.env.DATABASE_PUBLIC_URL || process.env.DATABASE_URL } },
  });
  try {
    const c = await prisma.commission.findUnique({
      where: { id: ID },
      include: { recipientCode: { select: { ownerName: true } } },
    });
    if (!c) throw new Error('No existe la comisión.');
    const ingreso = await prisma.incomeRecord.findFirst({
      where: { gateway: 'HOTMART', externalTxId: TX },
      select: { status: true, grossUsd: true, tenantId: true },
    });
    console.log(
      `Comisión ${c.amount} USD de ${c.recipientCode?.ownerName} · ${c.status} · corte ${c.payoutBatchId ?? '—'} · libera ${c.availableAt?.toISOString()}`,
    );
    console.log(`Ingreso ${TX}: ${ingreso?.status} ${ingreso?.grossUsd} USD`);

    if (c.externalTxId !== TX) throw new Error(`La comisión es de ${c.externalTxId}, no de ${TX}.`);
    if (ingreso?.status !== 'PAGADO') throw new Error('El cobro ya no está PAGADO: no se reactiva.');
    if (c.status !== 'REJECTED' || c.payoutBatchId) {
      console.log('No está anulada o ya tiene corte: nada que hacer.');
      return;
    }
    if (!APLICAR) {
      console.log('Simulación: pasaría a PENDING y entraría al corte del 30-dic. Para aplicar: --aplicar');
      return;
    }

    const nota =
      '[2026-12-14] Reactivada por decisión de Sara: HP4277799058 no se pudo reembolsar ' +
      '(la garantía de Hotmart cerró el 13-dic) y el dinero quedó recibido. Va al corte del 30-dic.';
    const r = await prisma.commission.updateMany({
      where: { id: ID, status: 'REJECTED', payoutBatchId: null },
      data: { status: 'PENDING', notes: c.notes ? `${c.notes}\n${nota}` : nota },
    });
    if (r.count !== 1) throw new Error('Cambió mientras tanto: no se escribió nada.');
    await prisma.auditLog.create({
      data: {
        tenantId: ingreso.tenantId ?? null,
        action: 'COMMISSION_REACTIVATED',
        resource: `Commission:${ID}`,
        metadata: {
          tx: TX,
          monto: Number(c.amount),
          motivo: 'cobro no reembolsable; decisión de Sara, 2026-12-14',
          script: 'reactivar-comision-burguesia-2026-12.cjs',
        },
      },
    });
    const d = await prisma.commission.findUnique({ where: { id: ID }, select: { status: true, availableAt: true } });
    console.log(`Hecho: ${d.status}, libera ${d.availableAt.toISOString()}.`);
  } finally {
    await prisma.$disconnect();
  }
})().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
