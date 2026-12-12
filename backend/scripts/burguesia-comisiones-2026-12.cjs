// La burguesia: comisiones de Nicolás ¡TeamClosers! (BGXM2QWQ, 5 %) — dic-2026.
//
// Por qué (decisión de Sara, 2026-12-12): Clubify REEMBOLSA en Hotmart los dos
// cobros del 5-dic (HP4277799058 y HP1459528689, ambos de la suscripción
// L5OJ250G, oferta vkfveas1) y cancela la suscripción. El negocio sí pagó el
// período por transferencia (pago MANUAL de 68 USD del 27-nov). Queda viva SOLO
// la comisión de ese pago manual.
//
//  (a) bec8b844: nació del pago manual del 27-nov (businessDate 27-nov,
//      periodKey 2026-11) pero el relleno le estampó la ÚLTIMA transacción de
//      Hotmart del negocio, la de OCTUBRE (HP2847213770), cuya comisión
//      (fa5b94db) ya se pagó. Se re-enlaza al pago manual y se rehace sobre 68:
//      5 % de 68 = 3,40, con baseAmountUsd 68 para que un recálculo no la
//      devuelva a 2,50. `hotmartTransactionId` queda en null: así la lista la
//      etiqueta «Pago manual» (comision-de-pago-manual.ts).
//  (b) d13b81af: comisión del cobro HP4277799058 que se va a reembolsar →
//      REJECTED con nota. Hacerlo antes del aviso no rompe nada: la anulación
//      del webhook ignora las REJECTED (anular-comisiones-de-reembolso.ts) y es
//      idempotente. Y evita que, si el primer reembolso que llega es el de
//      HP4277799058, la comisión se TRASPASE a HP1459528689 (que en ese momento
//      sigue PAGADO y cuenta como «pago sustituto», revertir-devolucion.ts).
//
// Además imprime el estado del negocio y SIMULA qué hará cada reembolso según el
// orden en que lleguen (sustituto / período actual → cancelación inmediata).
//
//   railway run --service backend --environment production --project ba90d94d-7e6d-4056-85ad-0e3f24e8d43a \
//     node scripts/burguesia-comisiones-2026-12.cjs            # mira
//   ... node scripts/burguesia-comisiones-2026-12.cjs --aplicar  # aplica
const { PrismaClient } = require('@prisma/client');
const p = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_PUBLIC_URL || process.env.DATABASE_URL } } });
const APLICAR = process.argv.includes('--aplicar');

const CODIGO = 'BGXM2QWQ';
const TX_OCT = 'HP2847213770';
const TX_MANUAL = 'b40065cb-84d1-4f03-8e1b-294b31c5fff7';
const TX_DIC_A = 'HP4277799058';
const TX_DIC_B = 'HP1459528689';
const COM_MANUAL = 'bec8b844';
const COM_DIC = 'd13b81af';
const BASE_MANUAL = 68;
const HOY = '2026-12-12';
const DIA = 86_400_000;

const n = (x) => (x == null ? null : Number(x));
const ymd = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '-');
const noPagada = (c) =>
  c.paymentStatus === 'PENDING' && Number(c.amountPaid) <= 0 && !c.payoutBatchId && !c.payoutItem && c.status !== 'PAID';

async function unaComision(prefijo, recipientCodeId) {
  const filas = await p.commission.findMany({
    where: { id: { startsWith: prefijo }, recipientCodeId },
    select: {
      id: true, amount: true, amountPaid: true, status: true, paymentStatus: true, baseAmountUsd: true,
      appliedPercent: true, payoutBatchId: true, payoutItem: { select: { id: true } }, notes: true,
      externalTxId: true, hotmartTransactionId: true, ingresoId: true, businessDate: true, periodKey: true,
      referralUseId: true, reglaColaboradorId: true,
    },
  });
  if (filas.length !== 1) throw new Error(`Esperaba 1 comisión ${prefijo}… de ${CODIGO}, hay ${filas.length}`);
  return filas[0];
}

(async () => {
  // ── Ingresos ──
  const ings = await p.incomeRecord.findMany({
    where: { externalTxId: { in: [TX_OCT, TX_MANUAL, TX_DIC_A, TX_DIC_B] } },
    select: { id: true, externalTxId: true, gateway: true, grossUsd: true, status: true, saleDate: true, tenantId: true, brandName: true, category: true },
  });
  const ing = Object.fromEntries(ings.map((i) => [i.externalTxId, i]));
  console.log('== Ingresos ==');
  for (const tx of [TX_OCT, TX_MANUAL, TX_DIC_A, TX_DIC_B]) {
    const i = ing[tx];
    console.log(i ? `  ${tx.padEnd(36)} ${i.gateway.padEnd(8)} ${n(i.grossUsd)} ${i.status} ${ymd(i.saleDate)} ${i.category ?? ''}` : `  ${tx}: NO EXISTE`);
  }
  const manual = ing[TX_MANUAL];
  if (!manual || manual.gateway !== 'MANUAL' || n(manual.grossUsd) !== BASE_MANUAL || manual.status !== 'PAGADO') {
    throw new Error(`El ingreso manual ${TX_MANUAL} no está como se esperaba: ${JSON.stringify(manual)}`);
  }
  const tenantId = manual.tenantId;
  if (!tenantId) throw new Error('El ingreso manual no tiene negocio');

  // ── Negocio ──
  const t = await p.tenant.findUnique({
    where: { id: tenantId },
    select: {
      id: true, brandName: true, status: true, manualPayment: true, hotmartSubscriberCode: true, hotmartTransactionId: true,
      currentPeriodEnd: true, lastChargeAt: true, failedPaymentCount: true, canceledAt: true, cancelSource: true,
      suspendedAt: true, planPeriodicity: true, subscriptionPriceUsd: true,
    },
  });
  console.log('\n== Negocio ==');
  console.log(`  ${t.brandName} (${t.id}) status=${t.status} manualPayment=${t.manualPayment} periodicidad=${t.planPeriodicity} precio=${n(t.subscriptionPriceUsd)}`);
  console.log(`  hotmartSubscriberCode=${t.hotmartSubscriberCode} hotmartTransactionId=${t.hotmartTransactionId}`);
  console.log(`  currentPeriodEnd=${ymd(t.currentPeriodEnd)} lastChargeAt=${ymd(t.lastChargeAt)} failed=${t.failedPaymentCount} canceledAt=${ymd(t.canceledAt)} (${t.cancelSource ?? '-'}) suspendedAt=${ymd(t.suspendedAt)}`);
  const usos = await p.referralUse.findMany({ where: { tenantId }, select: { id: true, status: true, referralCode: { select: { code: true } } } });
  console.log(`  referidos: ${usos.map((u) => `${u.referralCode.code}=${u.status}`).join(', ') || '-'}`);
  const mps = await p.manualPayment.findMany({ where: { tenantId }, orderBy: { paidAt: 'asc' }, select: { id: true, paidAt: true, amount: true, currency: true, periodStart: true, periodEnd: true } });
  for (const m of mps) console.log(`  pago manual ${m.id.slice(0, 8)} ${ymd(m.paidAt)} ${n(m.amount)} ${m.currency ?? ''} cubre ${ymd(m.periodStart)}→${ymd(m.periodEnd)}`);

  // ── Simulación de los reembolsos (misma regla que el código) ──
  // Sustituto: otro ingreso PAGADO del negocio a ±3 días y >= monto − 1, no UPGRADE/OTRO
  // (revertir-devolucion.ts). Período actual: tx === tenant.hotmartTransactionId
  // (hotmart.service.ts, case PURCHASE_REFUNDED), salvo que haya sustituto.
  console.log('\n== Qué hará cada reembolso según el orden ==');
  const otros = await p.incomeRecord.findMany({
    where: { tenantId, status: 'PAGADO' },
    select: { externalTxId: true, saleDate: true, grossUsd: true, category: true, gateway: true },
  });
  const simular = (tx, yaReembolsados) => {
    const dev = ing[tx];
    if (!dev) return `${tx}: sin ingreso`;
    const s = otros.find(
      (o) => o.externalTxId !== tx && !yaReembolsados.includes(o.externalTxId) && !['UPGRADE', 'OTRO'].includes(String(o.category ?? '')) &&
        Math.abs(new Date(o.saleDate) - new Date(dev.saleDate)) <= 3 * DIA && Number(o.grossUsd) >= Number(dev.grossUsd) - 1,
    );
    const actual = !t.hotmartTransactionId || tx === t.hotmartTransactionId;
    if (s) return `${tx}: sustituto ${s.externalTxId} (${s.gateway}) → comisiones TRASPASADAS, negocio NO se cancela`;
    return `${tx}: sin sustituto → comisiones ANULADAS; ${actual ? 'ES el cobro actual → CANCELA y SUSPENDE el negocio YA (SMS + correo + referido CHURNED)' : 'cobro viejo → negocio intacto'}`;
  };
  console.log(`  Orden A→B: 1) ${simular(TX_DIC_A, [])}`);
  console.log(`             2) ${simular(TX_DIC_B, [TX_DIC_A])}`);
  console.log(`  Orden B→A: 1) ${simular(TX_DIC_B, [])}`);
  console.log(`             2) ${simular(TX_DIC_A, [TX_DIC_B])}`);

  // ── Comisiones ──
  const rc = await p.referralCode.findUnique({ where: { code: CODIGO }, select: { id: true, ownerName: true } });
  if (!rc) throw new Error(`No existe el código ${CODIGO}`);
  const todas = await p.commission.findMany({
    where: { recipientCodeId: rc.id, referralUse: { tenantId } },
    orderBy: { businessDate: 'asc' },
    select: { id: true, amount: true, status: true, paymentStatus: true, externalTxId: true, hotmartTransactionId: true, businessDate: true, periodKey: true, baseAmountUsd: true },
  });
  console.log(`\n== Comisiones de ${rc.ownerName} (${CODIGO}) en ${t.brandName} ==`);
  for (const c of todas) {
    console.log(`  ${c.id.slice(0, 8)} ${n(c.amount)} base=${n(c.baseAmountUsd)} ${c.status}/${c.paymentStatus} ${ymd(c.businessDate)} ${c.periodKey ?? '-'} tx=${c.externalTxId ?? '-'}/${c.hotmartTransactionId ?? '-'}`);
  }

  const a = await unaComision(COM_MANUAL, rc.id);
  const b = await unaComision(COM_DIC, rc.id);
  const pct = Number(a.appliedPercent ?? 5);
  if (pct !== 5) throw new Error(`${COM_MANUAL}: appliedPercent ${pct}, esperaba 5`);
  const nuevo = Math.round((pct / 100) * BASE_MANUAL * 100) / 100;

  // (a) decidir
  const aHecha = a.externalTxId === TX_MANUAL && Number(a.amount) === nuevo && Number(a.baseAmountUsd) === BASE_MANUAL;
  let planA = null;
  if (aHecha) {
    console.log(`\n(a) ${COM_MANUAL}: ya re-enlazada a ${TX_MANUAL.slice(0, 8)} con ${nuevo} sobre ${BASE_MANUAL}. Nada que hacer.`);
  } else {
    if (a.status !== 'PENDING' || !noPagada(a)) throw new Error(`(a) ${a.id}: ${a.status}/${a.paymentStatus}, amountPaid ${a.amountPaid}, lote ${a.payoutBatchId ?? '-'}: no se toca.`);
    if (a.externalTxId !== TX_OCT && a.hotmartTransactionId !== TX_OCT) throw new Error(`(a) ${a.id}: tx ${a.externalTxId}/${a.hotmartTransactionId}, esperaba ${TX_OCT}`);
    if (ymd(a.businessDate) !== '2026-11-27' || a.periodKey !== '2026-11') throw new Error(`(a) ${a.id}: fecha ${ymd(a.businessDate)} / ${a.periodKey}, esperaba 2026-11-27 / 2026-11`);
    if (Number(a.amount) !== 2.5) throw new Error(`(a) ${a.id}: monto ${a.amount}, esperaba 2.50`);
    if (a.reglaColaboradorId) console.log(`  aviso: ${COM_MANUAL} tiene reglaColaboradorId=${a.reglaColaboradorId}`);
    planA = a;
    console.log(`\n(a) ${a.id}: ${n(a.amount)} sobre ${n(a.baseAmountUsd)} tx ${TX_OCT} → ${nuevo} = ${pct}% de ${BASE_MANUAL}, tx ${TX_MANUAL} (ingreso ${manual.id.slice(0, 8)}), hotmartTransactionId null`);
  }

  // (b) decidir
  let planB = null;
  if (b.status === 'REJECTED') {
    console.log(`(b) ${COM_DIC}: ya REJECTED. Nada que hacer.`);
  } else {
    if (b.status !== 'PENDING' || !noPagada(b)) throw new Error(`(b) ${b.id}: ${b.status}/${b.paymentStatus}, amountPaid ${b.amountPaid}, lote ${b.payoutBatchId ?? '-'}: no se toca.`);
    if (b.externalTxId !== TX_DIC_A && b.hotmartTransactionId !== TX_DIC_A) throw new Error(`(b) ${b.id}: tx ${b.externalTxId}/${b.hotmartTransactionId}, esperaba ${TX_DIC_A}`);
    if (Number(b.amount) !== 3.4) throw new Error(`(b) ${b.id}: monto ${b.amount}, esperaba 3.40`);
    planB = b;
    console.log(`(b) ${b.id}: ${n(b.amount)} PENDING tx ${TX_DIC_A} → REJECTED`);
  }

  // ¿Alguna comisión viva por HP1459528689?
  const porB = await p.commission.count({ where: { OR: [{ externalTxId: TX_DIC_B }, { hotmartTransactionId: TX_DIC_B }], status: { notIn: ['REJECTED', 'ADJUSTMENT'] } } });
  console.log(`    Comisiones vivas por ${TX_DIC_B} (cualquier colaborador): ${porB}`);
  const porA = await p.commission.count({ where: { OR: [{ externalTxId: TX_DIC_A }, { hotmartTransactionId: TX_DIC_A }], status: { notIn: ['REJECTED', 'ADJUSTMENT'] }, NOT: { id: b.id } } });
  console.log(`    Otras comisiones vivas por ${TX_DIC_A} (cualquier colaborador): ${porA}`);

  if (!planA && !planB) return;
  if (!APLICAR) { console.log('\n(Solo mirando. Corre con --aplicar para escribir.)'); return; }

  const ops = []; // funciones (tx) => promesa: se corren en UNA transacción interactiva
  if (planA) {
    const nota = `[${HOY}] Re-enlazada al pago MANUAL del 27-nov (${TX_MANUAL}, ${BASE_MANUAL} USD): el relleno le había puesto la transacción de octubre ${TX_OCT}, cuya comisión ya se pagó. ${n(planA.amount)} → ${nuevo} (${pct}% de ${BASE_MANUAL}). Sara, 2026-12-12.`;
    ops.push(
      (db) => db.commission.updateMany({
        // Condicional: si alguien la paga o la mete en un corte entre la lectura y esto, no se toca.
        where: { id: planA.id, status: 'PENDING', paymentStatus: 'PENDING', amountPaid: { lte: 0 }, payoutBatchId: null, payoutItem: { is: null } },
        data: { amount: nuevo, baseAmountUsd: BASE_MANUAL, externalTxId: TX_MANUAL, hotmartTransactionId: null, ingresoId: manual.id, notes: planA.notes ? `${planA.notes}\n${nota}` : nota },
      }),
      (db) => db.auditLog.create({
        data: {
          tenantId,
          action: 'COMMISSION_AMOUNT_CORRECTED',
          resource: `Commission:${planA.id}`,
          metadata: { script: 'burguesia-comisiones-2026-12.cjs', antes: { amount: n(planA.amount), base: n(planA.baseAmountUsd), externalTxId: planA.externalTxId, hotmartTransactionId: planA.hotmartTransactionId, ingresoId: planA.ingresoId }, despues: { amount: nuevo, base: BASE_MANUAL, externalTxId: TX_MANUAL, hotmartTransactionId: null, ingresoId: manual.id } },
        },
      }),
    );
  }
  if (planB) {
    const nota = `[${HOY}] Anulada por decisión de Sara: Clubify reembolsa en Hotmart los cobros del 5-dic (${TX_DIC_A} y ${TX_DIC_B}) y cancela la suscripción L5OJ250G. El período lo pagó el pago manual del 27-nov, que conserva su comisión. No se había pagado al afiliado.`;
    ops.push(
      (db) => db.commission.updateMany({
        where: { id: planB.id, status: 'PENDING', paymentStatus: 'PENDING', amountPaid: { lte: 0 }, payoutBatchId: null, payoutItem: { is: null } },
        data: { status: 'REJECTED', notes: planB.notes ? `${planB.notes}\n${nota}` : nota },
      }),
      (db) => db.auditLog.create({
        data: {
          tenantId,
          action: 'COMMISSION_REJECTED',
          resource: `Commission:${planB.id}`,
          metadata: { script: 'burguesia-comisiones-2026-12.cjs', tx: TX_DIC_A, monto: n(planB.amount), motivo: 'reembolso decidido por Sara, 2026-12-12' },
        },
      }),
    );
  }
  await p.$transaction(async (db) => {
    for (const op of ops) {
      const r = await op(db);
      // Si una fila cambió de estado entre la lectura y esto, se deshace TODO.
      if (r && typeof r.count === 'number' && r.count !== 1) throw new Error('Una comisión cambió de estado entre la lectura y la escritura: no se aplicó nada.');
    }
  }, { timeout: 30_000 });
  const va = await p.commission.findUnique({ where: { id: a.id }, select: { amount: true, baseAmountUsd: true, status: true, externalTxId: true } });
  const vb = await p.commission.findUnique({ where: { id: b.id }, select: { amount: true, status: true } });
  console.log(`\nAPLICADO. ${a.id.slice(0, 8)}: ${va.amount} sobre ${va.baseAmountUsd} (${va.status}) tx ${va.externalTxId}. ${b.id.slice(0, 8)}: ${vb.amount} ${vb.status}.`);
})().catch((e) => { console.error('ERROR', e.message); process.exitCode = 1; }).finally(() => p.$disconnect());
