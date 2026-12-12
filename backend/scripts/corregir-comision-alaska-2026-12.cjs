// Corrige la comisión de Alaska helados y granizados antes del corte del 15-dic.
//
// Por qué: Alaska pagó el trimestral con la oferta Hotmart `lbzv79oc` («Clubify
// Plan Trimestral 50% Off»): 273.933,82 COP = 75 USD, y así está en
// Contabilidad. La comisión de Nicolás Quintero (TAFMPWK5) nació sobre 150
// (el trimestral lleno) → 15 USD. Debe ser 10 % de 75 = 7,50.
// Ordenado en el chat el 2026-12-12 («Corrige antes del corte»).
//
// Solo toca ESA comisión (PENDIENTE, sin pagar). Deja `baseAmountUsd` = 75 para
// que ningún recálculo posterior la devuelva a 15 (los recálculos rehacen sobre
// `baseAmountUsd`). No cambia el precio del negocio.
//
//   railway run --service backend --environment production --project ba90d94d-7e6d-4056-85ad-0e3f24e8d43a \
//     node scripts/corregir-comision-alaska-2026-12.cjs            # mira
//   ... node scripts/corregir-comision-alaska-2026-12.cjs --aplicar  # aplica
const { PrismaClient } = require('@prisma/client');
const p = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_PUBLIC_URL || process.env.DATABASE_URL } } });
const APLICAR = process.argv.includes('--aplicar');
const TX = 'HP0694628738';
const CODIGO = 'TAFMPWK5';
const BASE = 75;

(async () => {
  const ing = await p.incomeRecord.findFirst({ where: { externalTxId: TX }, select: { grossUsd: true, status: true, brandName: true } });
  if (!ing || Number(ing.grossUsd) !== BASE || ing.status !== 'PAGADO') {
    throw new Error(`El ingreso ${TX} no está como se esperaba: ${JSON.stringify(ing)}`);
  }
  const rc = await p.referralCode.findUnique({ where: { code: CODIGO }, select: { id: true, ownerName: true } });
  const coms = await p.commission.findMany({
    where: { recipientCodeId: rc.id, OR: [{ externalTxId: TX }, { hotmartTransactionId: TX }] },
    select: { id: true, amount: true, amountPaid: true, status: true, paymentStatus: true, baseAmountUsd: true, appliedPercent: true, payoutBatchId: true, notes: true },
  });
  if (coms.length !== 1) throw new Error(`Esperaba 1 comisión de ${CODIGO} por ${TX}, hay ${coms.length}`);
  const c = coms[0];
  const pct = Number(c.appliedPercent ?? 10);
  const nuevo = Math.round((pct / 100) * BASE * 100) / 100;
  console.log(`${rc.ownerName} · ${ing.brandName} · ${c.status}/${c.paymentStatus} · ${c.amount} = ${pct}% de ${c.baseAmountUsd} → ${nuevo} = ${pct}% de ${BASE}`);

  if (Number(c.amount) === nuevo && Number(c.baseAmountUsd) === BASE) { console.log('Ya estaba corregida. Nada que hacer.'); return; }
  if (c.paymentStatus !== 'PENDING' || Number(c.amountPaid) > 0 || c.payoutBatchId) {
    throw new Error('La comisión ya está en un corte o tiene pagos: no se toca aquí.');
  }
  if (!APLICAR) { console.log('\n(Solo mirando. Corre con --aplicar para corregirla.)'); return; }

  const nota = `[2026-12-12] Corregida antes del corte: ${c.amount} → ${nuevo}. Alaska pagó la oferta lbzv79oc (trimestral 50% off) = ${BASE} USD, no 150.`;
  await p.$transaction([
    p.commission.update({
      where: { id: c.id },
      data: { amount: nuevo, baseAmountUsd: BASE, notes: c.notes ? `${c.notes}\n${nota}` : nota },
    }),
    p.auditLog.create({
      data: {
        action: 'COMMISSION_AMOUNT_CORRECTED',
        resource: `Commission:${c.id}`,
        metadata: { script: 'corregir-comision-alaska-2026-12.cjs', tx: TX, antes: Number(c.amount), despues: nuevo, baseAntes: Number(c.baseAmountUsd), baseDespues: BASE },
      },
    }),
  ]);
  const v = await p.commission.findUnique({ where: { id: c.id }, select: { amount: true, baseAmountUsd: true, status: true } });
  console.log(`APLICADO. Ahora: ${v.amount} sobre ${v.baseAmountUsd} (${v.status}).`);
})().catch((e) => { console.error('ERROR', e.message); process.exitCode = 1; }).finally(() => p.$disconnect());
