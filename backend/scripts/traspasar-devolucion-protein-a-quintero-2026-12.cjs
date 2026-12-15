/* eslint-disable */
/**
 * Protein Station (reembolso HP0032012122): lo que falta recuperar de Team
 * Closers se le descuenta a Nicolás Quintero en este mismo corte.
 *
 * La comisión de 7,50 USD se le pagó a «Nicolas ¡TeamClosers!» el 23-nov
 * (CORTE-2026-11-15) y su ajuste de -7,50 sigue pendiente sin nada
 * descontado. Esa cuenta solo tiene 3,40 por cobrar, así que quedaría -4,10
 * arrastrándose meses. Team Closers son las ventas de los closers a cargo de
 * Nicolás Quintero: Sara (2026-12-15) pidió descontar de una vez en este corte
 * lo que hace falta.
 *
 * Qué hace (todo en una transacción, solo si nada cambió mientras tanto):
 *  - El ajuste de Team Closers baja de -7,50 a -3,40: se compensa con sus
 *    3,40 de este corte y queda en 0.
 *  - Se crea un ajuste de -4,10 en la cuenta de Nicolás Quintero, que el
 *    corte descuenta al pagarle (`aplicarAjustes`).
 *  - AuditLog COMMISSION_ADJUSTMENT_TRANSFERRED.
 *
 * Los montos no van fijos: el traspaso es lo que Team Closers no alcanza a
 * cubrir con lo que tiene aprobado y sin pagar.
 *
 * Uso: railway run --service backend --environment production node scripts/traspasar-devolucion-protein-a-quintero-2026-12.cjs [--aplicar]
 */
const { PrismaClient } = require('@prisma/client');

const AJUSTE_ID_PREFIJO = '025de9c1';
const TX = 'HP0032012122';
const CODIGO_TEAM = 'BGXM2QWQ'; // Nicolas ¡TeamClosers!
const CODIGO_QUINTERO = 'TAFMPWK5'; // Nicolas Quintero (la cuenta con comisiones)
const APLICAR = process.argv.includes('--aplicar');
const r2 = (n) => Math.round(n * 100) / 100;

(async () => {
  const prisma = new PrismaClient({
    datasources: { db: { url: process.env.DATABASE_PUBLIC_URL || process.env.DATABASE_URL } },
  });
  try {
    const [team, quintero] = await Promise.all([
      prisma.referralCode.findUnique({ where: { code: CODIGO_TEAM }, select: { id: true, ownerName: true } }),
      prisma.referralCode.findUnique({ where: { code: CODIGO_QUINTERO }, select: { id: true, ownerName: true } }),
    ]);
    if (!team || !quintero) throw new Error('No encontré una de las dos cuentas.');

    const ajuste = await prisma.commission.findFirst({
      where: { id: { startsWith: AJUSTE_ID_PREFIJO }, recipientCodeId: team.id, status: 'ADJUSTMENT' },
    });
    if (!ajuste) throw new Error('No encontré el ajuste de Team Closers.');
    const debe = r2(-Number(ajuste.amount));
    console.log(`Ajuste ${ajuste.id.slice(0, 8)} de ${team.ownerName}: -${debe} · ${ajuste.paymentStatus} · descontado ${ajuste.amountPaid}`);
    if (ajuste.paymentStatus !== 'PENDING' || Number(ajuste.amountPaid) !== 0 || ajuste.payoutBatchId) {
      console.log('El ajuste ya se descontó (todo o parte): nada que hacer.');
      return;
    }

    const aprobadasTeam = await prisma.commission.findMany({
      where: { recipientCodeId: team.id, status: 'APPROVED', paymentStatus: { not: 'PAID' }, amount: { gt: 0 } },
      select: { amount: true },
    });
    const cubreTeam = r2(Math.min(debe, aprobadasTeam.reduce((a, c) => a + Number(c.amount), 0)));
    const traspaso = r2(debe - cubreTeam);
    const aprobadasQuintero = await prisma.commission.findMany({
      where: { recipientCodeId: quintero.id, status: 'APPROVED', paymentStatus: { not: 'PAID' }, amount: { gt: 0 } },
      select: { amount: true },
    });
    const otrosAjustesQuintero = await prisma.commission.findMany({
      where: { recipientCodeId: quintero.id, status: 'ADJUSTMENT', paymentStatus: 'PENDING', amount: { lt: 0 } },
      select: { amount: true },
    });
    const disponibleQuintero = r2(
      aprobadasQuintero.reduce((a, c) => a + Number(c.amount), 0) +
        otrosAjustesQuintero.reduce((a, c) => a + Number(c.amount), 0),
    );

    console.log(`${team.ownerName}: aprobado sin pagar ${r2(cubreTeam)} → cubre ${cubreTeam} de ${debe}.`);
    console.log(`Traspaso a ${quintero.ownerName}: -${traspaso} (le queda aprobado neto ${disponibleQuintero} antes del traspaso).`);
    if (traspaso <= 0) {
      console.log('Team Closers alcanza a cubrirlo solo: no hace falta traspasar.');
      return;
    }
    if (disponibleQuintero < traspaso) throw new Error('Quintero no tiene aprobado suficiente en este corte: no se traspasa.');
    if (!APLICAR) {
      console.log(`Simulación: el ajuste de Team Closers quedaría en -${cubreTeam} y a Quintero se le crearía uno de -${traspaso}. Para aplicar: --aplicar`);
      return;
    }

    const hoy = new Date();
    const stamp = hoy.toISOString().slice(0, 10);
    const notaTeam =
      `[${stamp}] Por decisión de Sara: de los $${debe.toFixed(2)} se recuperan $${cubreTeam.toFixed(2)} aquí; ` +
      `los $${traspaso.toFixed(2)} restantes se descuentan a ${quintero.ownerName} (responde por su equipo de closers).`;
    const notaQuintero =
      `Traspasado de ${team.ownerName}: reembolso de Protein Station (pago ${TX}). La comisión de $${debe.toFixed(2)} ` +
      `ya se había pagado a Team Closers el 23-nov; esa cuenta solo cubre $${cubreTeam.toFixed(2)}. ` +
      `Decisión de Sara, ${stamp}: se descuenta en este corte.`;

    await prisma.$transaction(async (tx) => {
      const w = await tx.commission.updateMany({
        where: { id: ajuste.id, status: 'ADJUSTMENT', paymentStatus: 'PENDING', amountPaid: 0, payoutBatchId: null },
        data: { amount: -cubreTeam, notes: ajuste.notes ? `${ajuste.notes}\n${notaTeam}` : notaTeam },
      });
      if (w.count !== 1) throw new Error('El ajuste cambió mientras tanto: no se escribió nada.');
      const nuevo = await tx.commission.create({
        data: {
          recipientCodeId: quintero.id,
          referralUseId: ajuste.referralUseId,
          businessGroupId: ajuste.businessGroupId,
          amount: -traspaso,
          currency: 'USD',
          status: 'ADJUSTMENT',
          paymentStatus: 'PENDING',
          amountPaid: 0,
          periodKey: `${ajuste.periodKey}-TRASPASO`,
          externalTxId: ajuste.externalTxId,
          businessDate: hoy,
          availableAt: hoy,
          notes: notaQuintero,
        },
      });
      await tx.auditLog.create({
        data: {
          action: 'COMMISSION_ADJUSTMENT_TRANSFERRED',
          resource: `Commission:${ajuste.id}`,
          metadata: {
            tx: TX,
            de: team.ownerName,
            a: quintero.ownerName,
            ajusteOriginal: -debe,
            quedaEnTeam: -cubreTeam,
            traspasado: -traspaso,
            ajusteNuevo: nuevo.id,
            motivo: 'decisión de Sara, 2026-12-15',
            script: 'traspasar-devolucion-protein-a-quintero-2026-12.cjs',
          },
        },
      });
      console.log(`Hecho: Team Closers queda con -${cubreTeam}; ajuste ${nuevo.id.slice(0, 8)} de -${traspaso} a ${quintero.ownerName}.`);
    });
  } finally {
    await prisma.$disconnect();
  }
})().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
