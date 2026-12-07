/**
 * Migración ADITIVA: crea la tabla `PosNegocio` (Clubify Facturación / POS).
 *
 * Una fila por negocio al que se le encendió el POS desde Admin → Facturación.
 * Va en tabla APARTE y no como columnas de `Tenant` a propósito: Prisma pide
 * todas las columnas del modelo, y una columna nueva en `Tenant` sin migrar
 * tumba TODO lo que lee negocios (pasó con `Card.stripStyle` el 2026-11-26).
 * Con tabla aparte, si alguien despliega antes de correr esto, solo falla la
 * pantalla de Facturación.
 *
 * Aditiva e idempotente: `CREATE TABLE IF NOT EXISTS`. No toca datos.
 *
 * Uso:  railway run --service backend --environment production \
 *         --project ba90d94d-7e6d-4056-85ad-0e3f24e8d43a \
 *         node scripts/apply-pos-migration.cjs
 */
const { PrismaClient } = require('@prisma/client');
// La URL pública primero: la interna solo resuelve dentro de Railway.
const p = new PrismaClient({
  datasources: {
    db: { url: process.env.DATABASE_PUBLIC_URL || process.env.DATABASE_URL },
  },
});

(async () => {
  await p.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "PosNegocio" (
      "tenantId"    TEXT PRIMARY KEY REFERENCES "Tenant"("id") ON DELETE CASCADE,
      "activo"      BOOLEAN NOT NULL DEFAULT false,
      "selloDesde"  TEXT NOT NULL DEFAULT 'scanner',
      "activadoPor" TEXT,
      "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);

  const cols = await p.$queryRawUnsafe(`
    SELECT column_name FROM information_schema.columns
    WHERE table_name = 'PosNegocio' ORDER BY ordinal_position
  `);
  const nombres = cols.map((c) => c.column_name);
  for (const c of ['tenantId', 'activo', 'selloDesde', 'activadoPor', 'createdAt', 'updatedAt']) {
    if (!nombres.includes(c)) throw new Error(`falta PosNegocio.${c}`);
  }
  const [{ n }] = await p.$queryRawUnsafe(
    `SELECT COUNT(*)::int AS n FROM "PosNegocio" WHERE "activo" = true`,
  );
  console.log(`listo · tabla PosNegocio (${nombres.join(', ')}) · negocios con POS: ${n}`);
  await p.$disconnect();
})().catch(async (e) => {
  console.error('ERROR:', e.message);
  await p.$disconnect();
  process.exit(1);
});
