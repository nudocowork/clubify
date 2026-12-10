// SOLO LECTURA. Alertas de la revisión diaria del 2026-12-10:
//  · Inconsistencia de monto: la burguesía (50 vs 68), Alaska (150 vs 75), TABÚ CLUB (150 vs 75).
//  · Comisión sin ingreso contable: Protein Station (2026-10-23 y 2026-11-24).
//
//   railway run --service backend --environment production --project ba90d94d-7e6d-4056-85ad-0e3f24e8d43a \
//     node scripts/diag-revision-2026-12-10.cjs
const { PrismaClient } = require('@prisma/client');
const p = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_PUBLIC_URL || process.env.DATABASE_URL } } });
const d = (v) => (v ? new Date(v).toISOString().slice(0, 16).replace('T', ' ') : '—');
const seguro = (q) => q.catch((e) => { console.log('   (no se pudo leer:', e.message.split('\n').pop(), ')'); return []; });

async function revisar(busca) {
  const ts = await seguro(p.$queryRawUnsafe(
    `SELECT id, slug, name, "brandName", status, "planPeriodicity", "manualPayment", "hotmartSubscriberCode",
            "lastChargeAt", "currentPeriodEnd", "businessGroupId", "whiteLabelId", "createdAt"
       FROM "Tenant" WHERE "deletedAt" IS NULL AND (name ILIKE $1 OR "brandName" ILIKE $1 OR slug ILIKE $1)`, `%${busca}%`));
  for (const t of ts) {
    console.log(`\n=== ${t.name} / ${t.brandName} (${t.slug}) ${t.status} · ${t.planPeriodicity ?? '—'} · manual=${t.manualPayment} · grupo=${t.businessGroupId ?? '—'} · alta ${d(t.createdAt)}`);
    console.log(`  último cobro ${d(t.lastChargeAt)} · próximo ${d(t.currentPeriodEnd)} · sub=${t.hotmartSubscriberCode ?? '—'}`);
    const inc = await seguro(p.$queryRawUnsafe(
      `SELECT "saleDate", "externalTxId", "grossUsd", status, gateway, category, "productName", "businessGroupId", "createdAt"
         FROM "IncomeRecord" WHERE "tenantId" = $1 OR ("businessGroupId" IS NOT NULL AND "businessGroupId" = $2)
        ORDER BY "saleDate" DESC LIMIT 10`, t.id, t.businessGroupId));
    for (const i of inc) console.log(`  INGRESO ${d(i.saleDate)} ${i.gateway} ${i.status} ${i.grossUsd} USD cat=${i.category ?? '—'} ${i.productName ?? ''} grupo=${i.businessGroupId ?? '—'} tx=${i.externalTxId} (creado ${d(i.createdAt)})`);
    const com = await seguro(p.$queryRawUnsafe(
      `SELECT c.id, c."createdAt", c."businessDate", c."baseAmountUsd", c."appliedPercent", c.amount, c.currency,
              c.status, c."paymentStatus", c."periodKey", c."hotmartTransactionId", c."payoutBatchId", rc.code receptor
         FROM "Commission" c JOIN "ReferralUse" ru ON ru.id = c."referralUseId"
         LEFT JOIN "ReferralCode" rc ON rc.id = c."recipientCodeId"
        WHERE ru."tenantId" = $1 ORDER BY c."createdAt" DESC LIMIT 10`, t.id));
    for (const c of com) console.log(`  COMISIÓN ${d(c.businessDate ?? c.createdAt)} base ${c.baseAmountUsd} × ${c.appliedPercent}% = ${c.amount} ${c.currency} · ${c.status}/${c.paymentStatus} · ${c.periodKey ?? '—'} · para ${c.receptor ?? '—'} · lote ${c.payoutBatchId ?? '—'} · tx=${c.hotmartTransactionId ?? '—'} (creada ${d(c.createdAt)})`);
    const ev = await seguro(p.$queryRawUnsafe(
      `SELECT "processedAt", "eventType", payload->'data'->'purchase'->>'transaction' tx,
              payload->'data'->'purchase'->'offer'->>'code' oferta,
              payload->'data'->'purchase'->'price'->>'value' valor,
              payload->'data'->'purchase'->'price'->>'currency_value' moneda,
              payload->'data'->'purchase'->'full_price'->>'value' lleno,
              payload->'data'->'product'->>'name' producto
         FROM "HotmartWebhookEvent" WHERE "tenantId" = $1 ORDER BY "processedAt" DESC LIMIT 8`, t.id));
    for (const e of ev) console.log(`  HOTMART ${d(e.processedAt)} ${e.eventType} ${e.valor} ${e.moneda ?? ''} (lleno ${e.lleno ?? '—'}) oferta=${e.oferta} ${e.producto ?? ''} tx=${e.tx}`);
    const mp = await seguro(p.$queryRawUnsafe(
      `SELECT "paidAt", "periodEnd", method, amount, currency, "createdAt" FROM "ManualPayment" WHERE "tenantId" = $1 ORDER BY "paidAt" DESC LIMIT 5`, t.id));
    for (const m of mp) console.log(`  MANUAL pagó ${d(m.paidAt)} hasta ${d(m.periodEnd)} ${m.method} ${m.amount} ${m.currency ?? ''} (registrado ${d(m.createdAt)})`);
  }
}

(async () => {
  for (const b of ['burgues', 'alaska', 'tab', 'protein']) { console.log(`\n########## ${b}`); await revisar(b); }
})()
  .catch((e) => { console.error('ERROR', e.message); process.exitCode = 1; })
  .finally(() => p.$disconnect());
