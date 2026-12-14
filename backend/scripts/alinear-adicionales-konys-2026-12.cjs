/**
 * Konys editó adicionales de su biblioteca y los productos se quedaron con el
 * precio viejo (antes de que editar la biblioteca llegara a los productos):
 *   - «Agranda tu cono XXL»   12.000 → 16.000 (19 productos)
 *   - «Michelar frutos rojos»  5.000 →  6.900 (4 productos)
 *   - «Agrandar limonada»      1.000 →  2.000 (1 producto)
 *
 * Alinea los extras de los productos al precio de la biblioteca: SOLO los de
 * Konys, SOLO esos tres nombres y SOLO si el producto tiene el precio viejo.
 * No se aplica a toda la plataforma a propósito: Extreme House tiene dos
 * adicionales llamados igual a distinto precio y ahí no hay nada que alinear.
 *
 * Uso: node scripts/alinear-adicionales-konys-2026-12.cjs            (ensayo)
 *      node scripts/alinear-adicionales-konys-2026-12.cjs --aplicar
 */
const { PrismaClient } = require('@prisma/client');
const p = new PrismaClient({
  datasources: { db: { url: process.env.DATABASE_PUBLIC_URL || process.env.DATABASE_URL } },
});
const KONYS = '2f275d54-b08d-4b72-a197-d9c61299990a';
const CASOS = [
  { name: 'Agranda tu cono XXL', viejo: 12000, nuevo: 16000 },
  { name: 'Michelar frutos rojos', viejo: 5000, nuevo: 6900 },
  { name: 'Agrandar limonada', viejo: 1000, nuevo: 2000 },
];
const aplicar = process.argv.includes('--aplicar');

(async () => {
  const t = await p.tenant.findUnique({ where: { id: KONYS }, select: { brandName: true } });
  if (!t || !/kony/i.test(t.brandName)) throw new Error('No es Konys: ' + JSON.stringify(t));
  let total = 0;
  for (const c of CASOS) {
    const lib = await p.adicional.findFirst({ where: { tenantId: KONYS, name: c.name } });
    if (!lib || Number(lib.price) !== c.nuevo) {
      console.log(`SALTO «${c.name}»: la biblioteca dice ${lib ? lib.price : 'nada'}, esperaba ${c.nuevo}`);
      continue;
    }
    const where = { product: { tenantId: KONYS }, name: c.name, price: c.viejo };
    const filas = await p.productExtra.findMany({ where, select: { product: { select: { name: true } } } });
    console.log(`«${c.name}» ${c.viejo} → ${c.nuevo}: ${filas.length} productos`);
    for (const f of filas) console.log('   -', f.product.name);
    if (aplicar && filas.length) {
      const r = await p.productExtra.updateMany({ where, data: { price: c.nuevo } });
      total += r.count;
      await p.auditLog.create({
        data: {
          tenantId: KONYS,
          action: 'ADICIONAL_ALINEADO_EN_PRODUCTOS',
          resource: 'ProductExtra',
          metadata: { nombre: c.name, de: c.viejo, a: c.nuevo, productos: r.count, script: 'alinear-adicionales-konys-2026-12.cjs' },
        },
      });
    }
  }
  console.log(aplicar ? `APLICADO: ${total} extras actualizados.` : 'ENSAYO: nada cambió. Repite con --aplicar.');
  await p.$disconnect();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
