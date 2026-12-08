/**
 * Migración ADITIVA: tabla `PaisConfirmado` (Clubify Facturación).
 *
 * Una fila por negocio que dijo en qué país está, en /activar o en el panel.
 * Va aparte de `Tenant` a propósito: una columna nueva en Tenant sin migrar
 * tumba todo Clubify. Con tabla aparte, si se despliega antes de correr esto,
 * el backend lo tolera: nadie aparece con país confirmado y el alta sigue.
 *
 * NO confirma el país de ningún negocio existente: `Tenant.country` vale «CO»
 * por defecto y no sabemos cuáles lo eligieron. Lo confirman ellos.
 *
 * Aditiva e idempotente. Uso (desde backend/):
 *   railway run --service backend --environment production \
 *     --project ba90d94d-7e6d-4056-85ad-0e3f24e8d43a \
 *     node scripts/apply-facturacion-migration.cjs
 */
const { PrismaClient } = require('@prisma/client');
const p = new PrismaClient({
  datasources: { db: { url: process.env.DATABASE_PUBLIC_URL || process.env.DATABASE_URL } },
});

(async () => {
  await p.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "PaisConfirmado" (
      "tenantId"     TEXT PRIMARY KEY REFERENCES "Tenant"("id") ON DELETE CASCADE,
      "country"      TEXT NOT NULL,
      "origen"       TEXT NOT NULL,
      "confirmadoEl" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  const cols = await p.$queryRawUnsafe(`
    SELECT column_name FROM information_schema.columns
    WHERE table_name = 'PaisConfirmado' ORDER BY ordinal_position
  `);
  const nombres = cols.map((c) => c.column_name);
  for (const c of ['tenantId', 'country', 'origen', 'confirmadoEl']) {
    if (!nombres.includes(c)) throw new Error(`falta PaisConfirmado.${c}`);
  }
  const [{ n }] = await p.$queryRawUnsafe(`SELECT COUNT(*)::int AS n FROM "PaisConfirmado"`);
  const lanz = await p.setting.findUnique({ where: { key: 'facturacion.lanzamientoOficial' } });
  console.log(
    `listo · tabla PaisConfirmado (${nombres.join(', ')}) · confirmados: ${n}` +
      ` · lanzamiento oficial: ${lanz?.value === 'true' ? 'ENCENDIDO' : 'apagado'}`,
  );
  await p.$disconnect();
})().catch(async (e) => {
  console.error('ERROR:', e.message);
  await p.$disconnect();
  process.exit(1);
});
