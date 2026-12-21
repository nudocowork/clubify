/**
 * Quita a Nicolas Rojas (JTK24H9Z) la venta de SEOUL MEDICINA ESTÉTICA LASER Y
 * SPA (Hotmart HP2942280309, 2026-12-21). Fue venta de la compañía: el enlace
 * de pago salió de la página principal desde un navegador que tenía guardado
 * su código (localStorage `clubify:ref`, sin vencimiento), y Hotmart lo
 * devolvió en `sck`.
 *
 * Borra el ReferralUse y sus comisiones (cascade), solo si NINGUNA está PAID.
 * Deja AuditLog. Por defecto solo muestra; con --aplicar escribe.
 */
const { PrismaClient } = require('@prisma/client');
const p = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_PUBLIC_URL || process.env.DATABASE_URL } } });
const TENANT = 'e37c7c21-d388-4251-8451-4c4251371e6a';
const CODE = 'JTK24H9Z';
const aplicar = process.argv.includes('--aplicar');

(async () => {
  const uses = await p.referralUse.findMany({
    where: { tenantId: TENANT, referralCode: { code: CODE } },
    include: { commissions: { select: { id: true, amount: true, status: true, periodKey: true, recipientCodeId: true } } },
  });
  const otras = await p.referralUse.count({ where: { tenantId: TENANT, referralCode: { code: { not: CODE } } } });
  console.log(`Atribuciones de ${CODE} en SEOUL: ${uses.length} · otras atribuciones del negocio: ${otras}`);
  for (const u of uses) console.log(JSON.stringify({ use: u.id, status: u.status, utmSource: u.utmSource, comisiones: u.commissions }));
  if (!uses.length) { console.log('Nada que hacer (ya se quitó).'); return; }
  const pagadas = uses.flatMap((u) => u.commissions).filter((c) => c.status === 'PAID');
  if (pagadas.length) { console.log('ALTO: hay comisiones PAGADAS, no se toca nada.', JSON.stringify(pagadas)); process.exit(2); }
  if (!aplicar) { console.log('Simulación. Corre con --aplicar para quitarla.'); return; }

  await p.$transaction(async (tx) => {
    await tx.auditLog.create({
      data: {
        actorId: null,
        tenantId: TENANT,
        action: 'commission.attribution_removed',
        resource: `tenant:${TENANT}`,
        metadata: {
          motivo: 'Venta de la compañía: el enlace de la página principal llevaba un código viejo guardado en el navegador (sck=JTK24H9Z). Pedido por Javier 2026-12-21.',
          hotmartTransaction: 'HP2942280309',
          code: CODE,
          uses: uses.map((u) => ({ id: u.id, status: u.status, utmSource: u.utmSource, comisiones: u.commissions.map((c) => ({ ...c, amount: String(c.amount) })) })),
        },
      },
    });
    await tx.referralUse.deleteMany({ where: { id: { in: uses.map((u) => u.id) } } });
  });
  const quedan = await p.referralUse.count({ where: { tenantId: TENANT, referralCode: { code: CODE } } });
  const comQuedan = await p.commission.count({ where: { id: { in: uses.flatMap((u) => u.commissions.map((c) => c.id)) } } });
  console.log(`APLICADO. Atribuciones que quedan: ${quedan} · comisiones que quedan: ${comQuedan}`);
})().catch((e) => { console.error(e.message); process.exit(1); }).finally(() => p.$disconnect());
