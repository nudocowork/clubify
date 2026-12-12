// Dos arreglos del 2026-12-12, aprobados por Sara (contadora):
//
// 1) TABÚ CLUB: pagó el trimestral con la oferta `lbzv79oc` (50% off) =
//    256.767 COP ≈ 75 USD (HP1803643937), pero la comisión de TAFMPWK5 se
//    calculó y PAGÓ sobre 150 → 15 en vez de 7,50. Se crea un AJUSTE de −7,50
//    (status ADJUSTMENT, PENDING) que el corte descuenta del bruto de Nicolás,
//    igual que los ajustes de devolución. Sin externalTxId a propósito: los
//    chequeos de devoluciones tratan un ajuste con tx de un ingreso PAGADO como
//    espurio, y el flujo de reembolso buscaría este ajuste si TABÚ devolviera.
//
// 2) La burguesía → `manualPayment = true` («paga por fuera»). Va a pagar por
//    transferencia y Sara va a cancelar sus suscripciones de Hotmart. Con
//    `failedPaymentCount=1` (el DELAYED de 64HC3UIM del 12-dic), el aviso de
//    cancelación lo SUSPENDERÍA en el acto (hotmart.service.ts:1806 solo lo
//    ignora con manualPayment). Su vencimiento sigue siendo currentPeriodEnd.
//
//   railway run ... node scripts/tabu-ajuste-y-burguesia-por-fuera-2026-12.cjs [--aplicar]
const { PrismaClient } = require('@prisma/client');
const p = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_PUBLIC_URL || process.env.DATABASE_URL } } });
const APLICAR = process.argv.includes('--aplicar');
const TX_TABU = 'HP1803643937';
const BURGUESIA_ID = 'be71eacb-4202-427b-b5f1-333c96ded9bd';

(async () => {
  // ── 1) TABÚ ──
  const rc = await p.referralCode.findUnique({ where: { code: 'TAFMPWK5' }, select: { id: true, ownerName: true } });
  const ing = await p.incomeRecord.findFirst({ where: { externalTxId: TX_TABU }, select: { grossUsd: true, status: true, brandName: true } });
  const pagada = await p.commission.findFirst({
    where: { recipientCodeId: rc.id, OR: [{ externalTxId: TX_TABU }, { hotmartTransactionId: TX_TABU }] },
    select: { id: true, amount: true, baseAmountUsd: true, appliedPercent: true, paymentStatus: true, referralUseId: true, notes: true },
  });
  if (!ing || Number(ing.grossUsd) !== 75 || ing.status !== 'PAGADO') throw new Error(`Ingreso TABÚ inesperado: ${JSON.stringify(ing)}`);
  if (!pagada || Number(pagada.amount) !== 15 || pagada.paymentStatus !== 'PAID') throw new Error(`Comisión TABÚ inesperada: ${JSON.stringify(pagada)}`);
  const clave = `AJUSTE-${TX_TABU}-${pagada.id}`;
  const ya = await p.commission.findFirst({ where: { periodKey: clave }, select: { id: true, amount: true, paymentStatus: true } });
  console.log(`TABÚ: ${rc.ownerName} cobró ${pagada.amount} sobre ${pagada.baseAmountUsd}; el ingreso es ${ing.grossUsd}. Debía 7,50 → ajuste −7,50 ${ya ? `(YA EXISTE ${ya.id} ${ya.amount} ${ya.paymentStatus})` : '(por crear)'}`);

  // ── 2) La burguesía ──
  const t = await p.tenant.findUnique({ where: { id: BURGUESIA_ID }, select: { name: true, status: true, manualPayment: true, failedPaymentCount: true, currentPeriodEnd: true } });
  console.log(`La burguesía: ${t.name} ${t.status} manualPayment=${t.manualPayment} failed=${t.failedPaymentCount} vence=${t.currentPeriodEnd?.toISOString().slice(0, 10)}`);
  if (t.status !== 'ACTIVE') throw new Error('La burguesía no está ACTIVE: revisar antes de tocar.');

  if (!APLICAR) { console.log('\n(Solo mirando. Corre con --aplicar.)'); return; }

  const ahora = new Date();
  await p.$transaction(async (tx) => {
    if (!ya) {
      const nota = `Ajuste por recuperar: TABÚ CLUB pagó la oferta lbzv79oc (trimestral 50% off) = 75 USD, tx ${TX_TABU}. La comisión ${pagada.id.slice(0, 8)} se pagó sobre 150 (15) y correspondía 7,50; se descuenta del siguiente corte. Aprobado por Sara el 2026-12-12.`;
      const aj = await tx.commission.create({
        data: {
          recipientCodeId: rc.id, referralUseId: pagada.referralUseId, amount: -7.5, currency: 'USD',
          status: 'ADJUSTMENT', paymentStatus: 'PENDING', amountPaid: 0, periodKey: clave,
          businessDate: ahora, availableAt: ahora, notes: nota,
        },
        select: { id: true },
      });
      await tx.commission.update({
        where: { id: pagada.id },
        data: { notes: `${pagada.notes ? pagada.notes + '\n' : ''}[2026-12-12] Pagada de más (15 sobre 150; el ingreso es 75). Se recupera con el ajuste ${aj.id.slice(0, 8)}.` },
      });
      await tx.auditLog.create({ data: { action: 'COMMISSION_ADJUSTMENT_CREATED', resource: `Commission:${aj.id}`, metadata: { script: 'tabu-ajuste-y-burguesia-por-fuera-2026-12.cjs', tx: TX_TABU, comisionPagada: pagada.id, monto: -7.5 } } });
      console.log(`APLICADO TABÚ: ajuste ${aj.id}`);
    }
    if (t.manualPayment !== true) {
      const r = await tx.tenant.updateMany({ where: { id: BURGUESIA_ID, status: 'ACTIVE' }, data: { manualPayment: true } });
      if (r.count !== 1) throw new Error('No se pudo marcar La burguesía');
      await tx.auditLog.create({ data: { tenantId: BURGUESIA_ID, action: 'TENANT_MANUAL_PAYMENT_ON', resource: `Tenant:${BURGUESIA_ID}`, metadata: { script: 'tabu-ajuste-y-burguesia-por-fuera-2026-12.cjs', motivo: 'Paga por transferencia; se cancelan sus suscripciones de Hotmart sin suspenderlo.' } } });
      console.log('APLICADO La burguesía: manualPayment = true');
    }
  });
})().catch((e) => { console.error('ERROR', e.message); process.exitCode = 1; }).finally(() => p.$disconnect());
